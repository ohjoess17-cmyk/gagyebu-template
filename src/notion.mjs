// 앱과 노션 사이의 중간 다리. 로그인한 구성원만 쓸 수 있다.
// 노션 토큰은 서버의 설정 표에만 있고 앱으로는 절대 돌려주지 않는다.
import { loadSettings, makeNotion, makeStore, NotionError, selfTest } from "./notion-core.mjs";
import { move, prepare } from "./notion-setup.mjs";

export const build = (admin, deps = {}) => {
  const json = (_req, status, body) => Response.json(body, { status });

  const client = (settings) =>
    makeNotion({ token: settings.token, ds: settings.ds, api: deps.api, props: settings.props, fetchImpl: deps.fetch, sleep: deps.sleep });

  /** 화면에 그대로 보여 줄 수 있는 말로 바꾼다 */
  const explain = (e) => {
    if (!(e instanceof NotionError)) {
      console.error("unexpected:", e?.message);
      return { code: "server_error", message: "처리하지 못했어요. 잠시 뒤 다시 해 주세요." };
    }
    console.error("notion:", e.code, e.status, e.message);
    let message = "노션에서 처리하지 못했어요. 잠시 뒤 다시 해 주세요.";
    if (["bad_request", "bad_id", "no_page", "many_pages"].includes(e.code)) message = e.message;
    else if (e.status === 401) message = "노션 연결이 끊겼어요. 설정에서 다시 연결해 주세요.";
    else if (e.status === 403) message = "노션 연결에 쓰기 권한이 없어요. 노션 연결 설정에서 내용 읽기·수정·추가를 켜 주세요.";
    else if (e.status === 404) message = "노션에서 그 줄을 찾지 못했어요. 새로 고친 뒤 다시 해 주세요.";
    else if (e.status === 429) message = "노션이 잠시 바빠요. 조금 뒤 다시 해 주세요.";
    else if (e.code === "network") message = "노션에 닿지 못했어요. 잠시 뒤 다시 해 주세요.";
    else if (e.status === 400) message = "노션이 이 값을 받지 않았어요. 값을 확인해 주세요.";
    return { code: "notion_" + e.code, message };
  };

  const checkMessage = (summary) => {
    const first = summary.errors[0];
    if (first?.at === "token") {
      return first.status === 401
        ? "토큰이 맞지 않아요. 노션 연결 화면의 API 토큰을 다시 복사해 주세요."
        : "노션에 닿지 못했어요. 잠시 뒤 다시 해 주세요.";
    }
    if (first?.status === 404) return "노션의 가계부 페이지에 이 연결이 추가돼 있는지 확인해 주세요. (페이지 오른쪽 위 ••• → 연결)";
    if (summary.missing.length) return `노션 표의 열 이름이 바뀌어서 읽지 못했어요. 이 열을 되돌려 주세요: ${summary.missing.map((m) => m.split(".")[1]).join(", ")}`;
    return "노션을 읽지 못했어요. 잠시 뒤 다시 해 주세요.";
  };

  /** 토큰으로 연결을 점검하고, 결과(숫자와 성공 여부만)를 적어 둔다 */
  const check = async (settings, member) => {
    const notion = makeNotion({ token: settings.token, ds: settings.ds, api: deps.api, fetchImpl: deps.fetch, sleep: deps.sleep });
    const { summary, props } = await selfTest(notion);
    summary.by = member.name;
    summary.requests = notion.stats.requests;
    const now = new Date().toISOString();
    await admin.from("notion_status").update({ ok: summary.ok, checked_at: now, summary }).eq("id", 1);
    return { summary, props, now };
  };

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
      const settings = await loadSettings(admin);

      if (body.op === "status") {
        const { data: st } = await admin.from("notion_status").select("ok, checked_at, summary").eq("id", 1).maybeSingle();
        return json(req, 200, {
          ready: settings.ready,
          connected: settings.connected,
          checked_at: st?.checked_at ?? null,
          last_check_ok: !!st?.ok,
          counts: st?.ok ? st.summary?.counts ?? null : null,
        });
      }

      if (body.op === "set_token") {
        const token = String(body.token ?? "").trim();
        if (!/^[A-Za-z0-9_-]{20,300}$/.test(token)) {
          return json(req, 400, { error: "bad_token", message: "토큰 모양이 아니에요. 노션 연결 화면의 API 토큰을 그대로 붙여 넣어 주세요." });
        }
        const notion = makeNotion({ token, api: deps.api, fetchImpl: deps.fetch, sleep: deps.sleep });
        const save = async (v) => {
          const { error } = await admin.from("notion_settings")
            .update({ ...v, updated_at: new Date().toISOString(), updated_by: member.name }).eq("id", 1);
          if (error) throw new Error("save: " + error.message);
        };
        try {
          await notion.me();
        } catch (e) {
          return json(req, 400, { error: "bad_token", message: checkMessage({ errors: [{ at: "token", status: e.status }], missing: [] }) });
        }
        const { data: members } = await admin.from("members").select("*").order("id");
        let made;
        try {
          made = await prepare(notion, { pageLink: String(body.page ?? "").trim(), names: members.map((m) => m.name), saved: settings, save });
        } catch (e) {
          const out = explain(e);
          return json(req, 400, { error: out.code, message: out.message });
        }
        // 다른 페이지로 새로 연결하면, 예전 페이지로 옮겼다는 표시는 지운다
        if (settings.page_id && settings.page_id !== made.page_id) await admin.from("notion_moved").delete();
        // 표는 준비됐다. 앱이 이어서 move(기록 옮기기)와 check(점검)를 부르고, 점검이 끝나야 노션을 쓰기 시작한다.
        await save({ token, ok: false, props: null, use_notion: true, page_id: made.page_id, ds: made.ds });
        return json(req, 200, { ready: false, connected: true, made: made.made });
      }

      if (body.op === "move") {
        if (!settings.connected || !settings.ds) return json(req, 409, { error: "not_connected", message: "노션이 연결돼 있지 않아요." });
        try {
          return json(req, 200, await move(client(settings), admin));
        } catch (e) {
          const out = explain(e);
          return json(req, 502, { error: out.code, message: out.message });
        }
      }

      if (body.op === "check") {
        if (!settings.connected) return json(req, 409, { error: "not_connected", message: "노션이 연결돼 있지 않아요." });
        const { summary, props, now } = await check(settings, member);
        await admin.from("notion_settings")
          .update(summary.ok ? { ok: true, props, updated_at: now } : { ok: false, updated_at: now }).eq("id", 1);
        if (!summary.ok) return json(req, 400, { error: "notion_check_failed", message: checkMessage(summary), missing: summary.missing });
        const after = await loadSettings(admin);
        return json(req, 200, { ready: after.ready, connected: true, counts: summary.counts });
      }

      if (body.op === "disconnect") {
        const { error } = await admin.from("notion_settings")
          .update({ token: null, ok: false, props: null, updated_at: new Date().toISOString(), updated_by: member.name }).eq("id", 1);
        if (error) throw new Error("save: " + error.message);
        return json(req, 200, { ready: false, connected: false });
      }

      if (body.op === "batch") {
        if (!settings.ready) return json(req, 409, { error: "not_ready", message: "노션이 연결돼 있지 않아요. 앱을 다시 열어 주세요." });
        const queries = Array.isArray(body.queries) ? body.queries.slice(0, 30) : [];
        const notion = client(settings);
        const store = makeStore(notion);
        const one = async (q) => {
          try {
            return { data: await store.run(q), error: null };
          } catch (e) {
            return { data: null, error: explain(e) };
          }
        };
        let results;
        if (queries.every((q) => q?.op === "select")) results = await Promise.all(queries.map(one));
        else {
          results = [];
          for (const q of queries) results.push(await one(q));
        }
        return json(req, 200, { results });
      }

      return json(req, 400, { error: "bad_request", message: "알 수 없는 요청이에요." });
    } catch (e) {
      console.error("unhandled:", e?.message);
      return json(req, 500, { error: "server_error", message: "서버에서 문제가 생겼어요." });
    }
  };
};
