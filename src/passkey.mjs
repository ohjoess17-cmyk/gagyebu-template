// 처음 설정과 로그인. 패스키(Face ID)로 본인을 확인하고 로그인 표(토큰)를 내준다. 비밀번호는 없다.
// 처음 설정은 설치한 사람만 할 수 있게, 설치할 때 정한 암호(SETUP_CODE)를 묻는다.
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { sha256Hex } from "./db.mjs";
import { cleanName, MAX_MEMBERS, seedCommon, seedMember } from "./seed.mjs";

const RP_NAME = "가계부";
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const THROTTLE_WINDOW_MS = 60 * 60 * 1000;
const THROTTLE_MAX = 10;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const must = (result) => {
  if (result.error) {
    console.error("db error:", result.error.message);
    throw new HttpError(500, "server_error", "서버에서 문제가 생겼어요.");
  }
  return result.data;
};
const normalizeCode = (code) => String(code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const randomCode = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => CODE_ALPHABET[b % 32]).join("");
const iso = (ms) => new Date(Date.now() + ms).toISOString();

export const makePasskey = ({ db, setupCode, origin, rpID }) => {
  const secret = String(setupCode ?? "").normalize("NFC").trim();
  const secretHash = () => sha256Hex("setup:" + secret);
  const meta = async (key) => must(await db.from("app_meta").select("*").eq("key", key).maybeSingle())?.value ?? null;
  const setMeta = async (key, value) => must(await db.from("app_meta").upsert({ key, value }));
  const hasPasskey = async () => must(await db.from("passkeys").select("id").limit(1)).length > 0;

  // ── 여러 번 틀리면 한 시간 동안 막는다 ──
  const fresh = (row) => !!row && Date.now() - Date.parse(row.window_start) < THROTTLE_WINDOW_MS;
  const throttleRow = async (key) => must(await db.from("auth_throttle").select("*").eq("key", key).maybeSingle());
  const guard = async (key) => {
    const row = await throttleRow(key);
    if (fresh(row) && row.count >= THROTTLE_MAX) {
      throw new HttpError(429, "too_many_attempts", "여러 번 틀려서 잠시 막혔어요. 한 시간 뒤에 다시 해 주세요.");
    }
  };
  const hit = async (key) => {
    const row = await throttleRow(key);
    must(await db.from("auth_throttle").upsert({
      key, count: fresh(row) ? row.count + 1 : 1, window_start: fresh(row) ? row.window_start : new Date().toISOString(),
    }));
  };

  /** 설치 암호가 맞는지. 길이나 내용이 드러나지 않게 해시끼리 견준다. */
  const checkSetupCode = async (code) => {
    if (secret.length < 8) {
      throw new HttpError(409, "no_setup_code", "설치 암호가 없거나 너무 짧아요. 설치한 컴퓨터에서 새 암호를 만들어 주세요. (설치 안내의 '막혔을 때'에 방법이 있어요)");
    }
    await guard("setup");
    if (await sha256Hex("setup:" + String(code ?? "").normalize("NFC").trim()) !== await secretHash()) {
      await hit("setup");
      throw new HttpError(400, "bad_setup_code", "설치 암호가 맞지 않아요. 설치가 끝날 때 나온 글자를 줄(-)까지 그대로 넣어 주세요.");
    }
  };

  const makeInvite = async (memberId, createdBy) => {
    // 아직 안 쓴 예전 코드는 지운다 (한 사람당 살아 있는 코드는 하나)
    must(await db.from("invites").delete().eq("member_id", memberId).is("used_at", null));
    const code = randomCode(5) + "-" + randomCode(5);
    const expires_at = iso(INVITE_TTL_MS);
    must(await db.from("invites").insert({ member_id: memberId, code_hash: await sha256Hex(normalizeCode(code)), created_by: createdBy ?? null, expires_at }));
    return { code, expires_at };
  };
  const liveInvite = (invite) => invite && !invite.used_at && Date.parse(invite.expires_at) > Date.now();
  const badInvite = () => new HttpError(400, "invalid_code", "등록 코드가 맞지 않거나 기한이 지났어요.");
  const findInvite = async (code) => {
    await guard("invite");
    const normalized = normalizeCode(code);
    const invite = normalized.length === 10
      ? must(await db.from("invites").select("*").eq("code_hash", await sha256Hex(normalized)).maybeSingle())
      : null;
    if (!liveInvite(invite)) { await hit("invite"); throw badInvite(); }
    return invite;
  };

  const saveChallenge = async (kind, challenge, inviteId) => {
    await db.from("webauthn_challenges").delete().lt("expires_at", new Date().toISOString());
    const id = crypto.randomUUID();
    must(await db.from("webauthn_challenges").insert({ id, kind, challenge, invite_id: inviteId, expires_at: iso(CHALLENGE_TTL_MS) }));
    return id;
  };
  // 한 번 쓴 challenge는 바로 지운다 (다시 쓰지 못하게)
  const takeChallenge = async (id, kind) => {
    const row = must(await db.from("webauthn_challenges").delete().eq("id", String(id ?? "")).eq("kind", kind).select("*"))[0];
    if (!row || Date.parse(row.expires_at) < Date.now()) throw new HttpError(400, "challenge_expired", "시간이 지나서 다시 시도해야 해요.");
    return row;
  };

  const requireMember = async (token) => {
    const { data } = await db.auth.getUser(token);
    if (!data?.user) throw new HttpError(401, "unauthorized", "로그인이 필요해요.");
    const member = must(await db.from("members").select("*").eq("user_id", data.user.id).maybeSingle());
    if (!member) throw new HttpError(403, "forbidden", "권한이 없어요.");
    return member;
  };
  const signIn = async (member) => ({ token: await db.startSession(member), user_id: member.user_id, member_name: member.name });
  const memberById = async (id) => must(await db.from("members").select("*").eq("id", id).single());

  const actions = {
    /** 앱을 열었을 때: 처음 설정이 필요한지. 이름 같은 것은 알려 주지 않는다. */
    async state() {
      if (!await hasPasskey()) return { setup_needed: true, code_ready: secret.length >= 8 };
      // 설치 암호를 새것으로 바꾸면 한 번, 폰을 잃어버린 사람이 다시 등록할 수 있다
      return { setup_needed: false, recovery: secret.length >= 8 && await meta("setup_code") !== await secretHash() };
    },

    /** 처음 설정: 쓰는 사람과 기본 분류를 만들고, 첫 사람의 등록 코드를 돌려준다 */
    async setup(body) {
      await checkSetupCode(body.code);
      if (await hasPasskey()) throw new HttpError(409, "already_set", "이미 설정이 끝난 가계부예요.");
      const names = (Array.isArray(body.names) ? body.names : []).map(cleanName).filter(Boolean);
      if (!names.length) throw new HttpError(400, "no_names", "쓰는 사람 이름을 한 명 이상 적어 주세요.");
      if (names.length > MAX_MEMBERS) throw new HttpError(400, "too_many", `${MAX_MEMBERS}명까지 쓸 수 있어요.`);
      checkNames(names);
      // 등록을 마치지 못하고 다시 온 경우를 위해, 비어 있는 상태에서 새로 만든다 (아직 아무도 로그인한 적이 없다)
      for (const t of ["members", "categories", "payment_methods"]) must(await db.from(t).delete());
      must(await db.from("members").insert(names.map((name, i) => ({ id: i + 1, name }))));
      await seedCommon(db);
      for (let i = 0; i < names.length; i++) await seedMember(db, names[i], i);
      await setMeta("origin", origin);
      return { ...await makeInvite(1), member_name: names[0] };
    },

    /** 폰을 잃어버렸을 때: Cloudflare에서 설치 암호를 새로 바꾼 사람만 등록 코드를 받을 수 있다 */
    async recover(body) {
      await checkSetupCode(body.code);
      if (await meta("setup_code") === await secretHash()) {
        throw new HttpError(409, "code_used", "이미 쓴 설치 암호예요. 설치한 컴퓨터에서 새 암호를 만든 뒤 다시 해 주세요. (설치 안내의 '막혔을 때'에 방법이 있어요)");
      }
      const member = must(await db.from("members").select("*").eq("name", cleanName(body.name) || "-").maybeSingle());
      if (!member) throw new HttpError(400, "no_member", "그 이름으로 쓰는 사람이 없어요. 처음에 적은 이름을 그대로 넣어 주세요.");
      const invite = await makeInvite(member.id);
      await setMeta("setup_code", await secretHash());
      return { ...invite, member_name: member.name };
    },

    async "register-options"(body) {
      const invite = await findInvite(body.code);
      const member = await memberById(invite.member_id);
      const existing = must(await db.from("passkeys").select("credential_id, transports").eq("member_id", member.id));
      const options = await generateRegistrationOptions({
        rpName: RP_NAME, rpID, userName: member.name, userDisplayName: member.name,
        userID: new TextEncoder().encode(`gagyebu-member-${member.id}`),
        attestationType: "none",
        excludeCredentials: existing.map((p) => ({ id: p.credential_id, transports: p.transports ?? undefined })),
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      });
      return { challenge_id: await saveChallenge("register", options.challenge, invite.id), options, member_name: member.name };
    },

    async "register-verify"(body) {
      const challenge = await takeChallenge(body.challenge_id, "register");
      const invite = must(await db.from("invites").select("*").eq("id", challenge.invite_id).maybeSingle());
      if (!liveInvite(invite)) throw badInvite();
      let info;
      try {
        const v = await verifyRegistrationResponse({
          response: body.credential, expectedChallenge: challenge.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        });
        info = v.verified ? v.registrationInfo : null;
      } catch (e) {
        console.error("registration verify failed:", e?.message);
      }
      if (!info) throw new HttpError(400, "verification_failed", "본인 확인에 실패했어요.");
      // 코드를 먼저 '사용함'으로 바꾼다. 동시에 두 번 쓰면 한쪽만 성공한다.
      const claimed = must(await db.from("invites").update({ used_at: new Date().toISOString() }).eq("id", invite.id).is("used_at", null).select("id"));
      if (!claimed.length) throw new HttpError(400, "invalid_code", "이미 사용한 등록 코드예요.");
      const first = !await hasPasskey();
      let member = await memberById(invite.member_id);
      if (!member.user_id) {
        must(await db.from("members").update({ user_id: crypto.randomUUID() }).eq("id", member.id).is("user_id", null));
        member = await memberById(member.id);
      }
      must(await db.from("passkeys").insert({
        member_id: member.id, user_id: member.user_id, credential_id: info.credential.id,
        public_key: isoBase64URL.fromBuffer(info.credential.publicKey), counter: info.credential.counter,
        transports: info.credential.transports ?? null,
        device_name: typeof body.device_name === "string" ? body.device_name.slice(0, 40) : null,
      }));
      // 첫 기기가 등록되면 설치 암호는 더 쓸 수 없다
      if (first) await setMeta("setup_code", await secretHash());
      return signIn(member);
    },

    async "login-options"() {
      const options = await generateAuthenticationOptions({ rpID, userVerification: "required", allowCredentials: [] });
      return { challenge_id: await saveChallenge("login", options.challenge, null), options };
    },

    async "login-verify"(body) {
      const challenge = await takeChallenge(body.challenge_id, "login");
      const id = typeof body.credential?.id === "string" ? body.credential.id : "";
      const passkey = id ? must(await db.from("passkeys").select("*").eq("credential_id", id).maybeSingle()) : null;
      if (!passkey) throw new HttpError(400, "unknown_passkey", "이 기기는 아직 등록되지 않았어요.");
      let v = null;
      try {
        v = await verifyAuthenticationResponse({
          response: body.credential, expectedChallenge: challenge.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
          credential: { id: passkey.credential_id, publicKey: isoBase64URL.toBuffer(passkey.public_key), counter: Number(passkey.counter), transports: passkey.transports ?? undefined },
        });
      } catch (e) {
        console.error("authentication verify failed:", e?.message);
      }
      if (!v?.verified) throw new HttpError(400, "verification_failed", "본인 확인에 실패했어요.");
      must(await db.from("passkeys").update({ counter: v.authenticationInfo.newCounter, last_used_at: new Date().toISOString() }).eq("id", passkey.id));
      const member = await memberById(passkey.member_id);
      if (member.user_id !== passkey.user_id) throw new HttpError(403, "forbidden", "권한이 없어요.");
      return signIn(member);
    },

    async logout(_body, token) { await db.auth.signOut(token); return { ok: true }; },

    async "create-invite"(body, token) {
      const me = await requireMember(token);
      const target = must(await db.from("members").select("*").eq("id", Number(body.member_id)).maybeSingle());
      if (!target) throw new HttpError(400, "bad_request", "누구의 코드인지 골라 주세요.");
      return { ...await makeInvite(target.id, me.id), member_name: target.name };
    },

    /** 쓰는 사람을 나중에 더한다 */
    async "add-member"(body, token) {
      await requireMember(token);
      const name = cleanName(body.name);
      if (!name) throw new HttpError(400, "no_names", "이름을 적어 주세요.");
      const members = must(await db.from("members").select("*").order("id"));
      if (members.length >= MAX_MEMBERS) throw new HttpError(400, "too_many", `${MAX_MEMBERS}명까지 쓸 수 있어요.`);
      checkNames([...members.map((m) => m.name), name]);
      must(await db.from("members").insert({ id: Math.max(...members.map((m) => m.id)) + 1, name }));
      await seedMember(db, name, members.length);
      return { member_name: name };
    },

    async "delete-passkey"(body, token) {
      const me = await requireMember(token);
      const mine = must(await db.from("passkeys").select("id").eq("member_id", me.id));
      if (!mine.some((p) => p.id === body.passkey_id)) throw new HttpError(404, "not_found", "등록된 기기를 찾지 못했어요.");
      if (mine.length <= 1) throw new HttpError(400, "last_passkey", "마지막 기기는 지울 수 없어요. 지우면 로그인할 방법이 없어져요.");
      must(await db.from("passkeys").delete().eq("id", body.passkey_id));
      return { ok: true };
    },

    // ── 단축어용 열쇠: 한 사람당 하나. 새로 만들면 예전 것은 못 쓴다 ──
    async "create-shortcut-token"(_body, token) {
      const me = await requireMember(token);
      must(await db.from("shortcut_tokens").delete().eq("member_id", me.id));
      const key = "gk_" + randomCode(32);
      must(await db.from("shortcut_tokens").insert({ member_id: me.id, user_id: me.user_id, token_hash: await sha256Hex(key) }));
      return { token: key, member_name: me.name };
    },
    async "delete-shortcut-token"(_body, token) {
      const me = await requireMember(token);
      must(await db.from("shortcut_tokens").delete().eq("member_id", me.id));
      return { ok: true };
    },
  };

  // 카드 주인을 결제방식 이름 안의 사람 이름으로 알아보므로, 한 이름이 다른 이름에 들어 있으면 헷갈린다
  function checkNames(names) {
    for (const a of names) {
      if (names.filter((b) => b.includes(a)).length > 1) {
        throw new HttpError(400, "same_names", `'${a}'이(가) 다른 이름과 겹쳐요. 서로 다른 이름으로 적어 주세요.`);
      }
    }
  }

  return async (req) => {
    const json = (status, body) => Response.json(body, { status });
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    try {
      const body = (await req.json().catch(() => null)) ?? {};
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (!Object.hasOwn(actions, String(body.action))) return json(400, { error: "bad_request", message: "알 수 없는 요청이에요." });
      return json(200, await actions[body.action](body, token));
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.code, message: e.message });
      console.error("unhandled:", e?.message);
      return json(500, { error: "server_error", message: "서버에서 문제가 생겼어요." });
    }
  };
};
