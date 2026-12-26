// 앱이 폰 알림을 켜고 끌 때 쓰는 입구.
// 로그인한 가족 구성원만 쓸 수 있다. 구독 주소는 서버만 읽는 표에 두고, 앱으로 돌려주지 않는다.
import { allowedEndpoint, makePush } from "./push-core.mjs";

// 한 사람이 알림을 켜 둘 수 있는 폰 수
const MAX_DEVICES = 5;

export const build = (admin, deps = {}) => {
  const makeSender = async () => {
    const { data } = await admin.from("app_meta").select("value").eq("key", "origin").maybeSingle();
    return makePush({ admin, fetchImpl: deps.fetch, subject: data?.value });
  };

  const json = (req, status, body) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });

  return async (req) => {
    if (req.method !== "POST") return json(req, 405, { error: "method_not_allowed" });
    try {
      const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      const unauthorized = () => json(req, 401, { error: "unauthorized", message: "로그인이 필요해요." });
      if (!jwt) return unauthorized();
      const { data: userData, error: userError } = await admin.auth.getUser(jwt);
      const user = userData?.user;
      if (userError || !user) return unauthorized();
      const { data: member } = await admin.from("members").select("id,name,user_id").eq("user_id", user.id).maybeSingle();
      if (!member) return unauthorized();

      const body = await req.json().catch(() => ({}));
      const endpoint = typeof body.endpoint === "string" ? body.endpoint : "";
      const mine = async () =>
        (await admin.from("push_subscriptions").select("id, endpoint, created_at").eq("member_id", member.id)
          .order("created_at", { ascending: true })).data ?? [];

      if (body.op === "key") return json(req, 200, { key: await (await makeSender()).publicKey() });

      if (body.op === "status") {
        const list = await mine();
        return json(req, 200, { on: !!endpoint && list.some((s) => s.endpoint === endpoint), devices: list.length });
      }

      if (body.op === "subscribe") {
        if (!allowedEndpoint(endpoint)) {
          return json(req, 400, { error: "bad_endpoint", message: "이 폰의 알림 주소를 받지 못했어요. 다시 해 주세요." });
        }
        // 같은 폰이 다른 사람 이름으로 남아 있으면 지금 로그인한 사람 것으로 바꾼다
        await admin.from("push_subscriptions").delete().eq("endpoint", endpoint);
        const list = await mine();
        for (const old of list.slice(0, Math.max(0, list.length - (MAX_DEVICES - 1)))) {
          await admin.from("push_subscriptions").delete().eq("id", old.id);
        }
        const { error } = await admin.from("push_subscriptions").insert({ member_id: member.id, endpoint });
        if (error) throw new Error("save: " + error.message);
        return json(req, 200, { on: true });
      }

      if (body.op === "unsubscribe") {
        if (endpoint) await admin.from("push_subscriptions").delete().eq("endpoint", endpoint).eq("member_id", member.id);
        return json(req, 200, { on: false });
      }

      if (body.op === "test") {
        const out = await (await makeSender()).sendTo(member.id);
        if (!out.devices) return json(req, 409, { error: "not_subscribed", message: "이 계정으로 알림을 켠 폰이 없어요." });
        if (!out.sent) return json(req, 502, { error: "push_failed", message: "알림을 보내지 못했어요. 알림을 껐다가 다시 켜 주세요." });
        return json(req, 200, { sent: out.sent });
      }

      return json(req, 400, { error: "bad_request", message: "알 수 없는 요청이에요." });
    } catch (e) {
      console.error("unhandled:", e?.message);
      return json(req, 500, { error: "server_error", message: "서버에서 문제가 생겼어요." });
    }
  };
};
