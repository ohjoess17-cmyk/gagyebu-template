// 폰 알림(웹 푸시)을 보내는 공통 코드. 앱(push.mjs)과 1분마다 도는 일(push-due.mjs)이 함께 쓴다.
// 알림에는 내용을 싣지 않는다: "가계부를 열어 보라"는 신호만 보내고, 글은 폰의 서비스 워커가 정해진 문장으로 띄운다.
// 그래서 지출 내용·금액은 애플 서버를 지나가지 않고, 암호화 라이브러리도 필요 없다 (VAPID 서명만 한다).
// 서명 열쇠는 서버가 처음 쓸 때 스스로 만들어 push_keys 표에 둔다. 그 표는 서버 함수만 읽을 수 있다.

const b64u = (bytes) => {
  const a = new Uint8Array(bytes);
  let bin = "";
  for (let i = 0; i < a.length; i++) bin += String.fromCharCode(a[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const utf8 = (s) => new TextEncoder().encode(s);

// 알려진 푸시 서비스의 주소만 받는다 (아무 주소로나 서버가 요청을 보내지 않게)
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
export const allowedEndpoint = (url) => {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" && !u.username && !u.port && String(url).length <= 1000 &&
      PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch (_e) {
    return false;
  }
};

export const makePush = ({ admin, fetchImpl, subject, now = () => Date.now() }) => {
  const doFetch = fetchImpl ?? ((...a) => fetch(...a));
  const readKeys = async () => (await admin.from("push_keys").select("*").eq("id", 1).maybeSingle()).data ?? null;

  /** 서명 열쇠를 읽는다. 없으면 한 번만 만든다 (동시에 두 번 만들어도 먼저 적힌 것 하나만 남는다). */
  const loadKeys = async () => {
    let row = await readKeys();
    if (!row?.private_jwk) {
      const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      const private_jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
      const public_key = b64u(await crypto.subtle.exportKey("raw", pair.publicKey));
      await admin.from("push_keys")
        .update({ private_jwk, public_key, jwt_cache: null, created_at: new Date(now()).toISOString() })
        .eq("id", 1).is("private_jwk", null);
      row = await readKeys();
    }
    if (!row?.private_jwk || !row.public_key) throw new Error("push keys missing");
    return row;
  };

  /** 푸시 서비스에 보여 줄 서명(JWT). 애플은 한 시간에 한 번보다 자주 새로 만들지 말라고 해서, 만든 것을 다시 쓴다. */
  const tokenFor = async (row, aud) => {
    const t = Math.floor(now() / 1000);
    const cache = row.jwt_cache ?? {};
    const hit = cache[aud];
    if (hit && hit.exp - t > 3600) return hit.token;
    const head = b64u(utf8(JSON.stringify({ typ: "JWT", alg: "ES256" })));
    const exp = t + 12 * 3600;
    const claims = b64u(utf8(JSON.stringify({ aud, exp, sub: subject || "https://example.com" })));
    const key = await crypto.subtle.importKey("jwk", row.private_jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(`${head}.${claims}`));
    const token = `${head}.${claims}.${b64u(sig)}`;
    row.jwt_cache = { ...cache, [aud]: { token, exp } };
    await admin.from("push_keys").update({ jwt_cache: row.jwt_cache }).eq("id", 1);
    return token;
  };

  /** 앱이 구독할 때 쓰는 공개 열쇠 */
  const publicKey = async () => (await loadKeys()).public_key;

  /** 그 사람이 알림을 켠 모든 폰에 신호를 보낸다. 더는 쓰지 않는 구독(404·410)은 지운다. */
  const sendTo = async (memberId) => {
    const { data: subs } = await admin.from("push_subscriptions").select("id, endpoint").eq("member_id", memberId);
    const out = { sent: 0, failed: 0, removed: 0, devices: (subs ?? []).length };
    if (!out.devices) return out;
    const row = await loadKeys();
    for (const s of subs) {
      try {
        if (!allowedEndpoint(s.endpoint)) throw new Error("endpoint not allowed");
        // Topic은 넣지 않는다: 애플이 BadWebPushTopic으로 알림을 모두 거절한다. 하나로 합치는 일은 서비스 워커의 tag가 한다.
        const res = await doFetch(s.endpoint, {
          method: "POST",
          headers: {
            Authorization: `vapid t=${await tokenFor(row, new URL(s.endpoint).origin)}, k=${row.public_key}`,
            TTL: "86400",
            Urgency: "high",
          },
        });
        if (res.status === 404 || res.status === 410) {
          await admin.from("push_subscriptions").delete().eq("id", s.id);
          out.removed++;
        } else if (res.status >= 200 && res.status < 300) {
          await admin.from("push_subscriptions").update({ last_ok_at: new Date(now()).toISOString() }).eq("id", s.id);
          out.sent++;
        } else {
          console.error("push refused:", res.status, (await res.text().catch(() => "")).slice(0, 200));
          out.failed++;
        }
      } catch (e) {
        console.error("push failed:", e?.message);
        out.failed++;
      }
    }
    return out;
  };

  return { publicKey, sendTo };
};
