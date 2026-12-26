// 가계부 서버의 입구. 화면 파일(public/)은 Cloudflare가 바로 내주고, /api/ 로 시작하는 요청만 여기로 온다.
import { ensureSchema, makeDb } from "./db.mjs";
import { makeData } from "./data.mjs";
import { makePasskey } from "./passkey.mjs";
import { build as buildNotion } from "./notion.mjs";
import { build as buildRecord } from "./record.mjs";
import { build as buildPush } from "./push.mjs";
import { notifyDue } from "./push-due.mjs";

const routes = {
  "/api/passkey": ({ db, env, url }) => makePasskey({ db, setupCode: env.SETUP_CODE, origin: url.origin, rpID: url.hostname }),
  "/api/data": ({ db }) => makeData({ db }),
  "/api/notion": ({ db, env }) => buildNotion(db, { api: env.NOTION_API }),
  "/api/record": ({ db, env }) => buildRecord(db, { api: env.NOTION_API }),
  "/api/push": ({ db }) => buildPush(db),
};

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const route = Object.hasOwn(routes, url.pathname) ? routes[url.pathname] : null;
    if (!route) return Response.json({ error: "not_found" }, { status: 404 });
    try {
      await ensureSchema(env.DB);
      const res = await route({ db: makeDb(env.DB), env, url })(req);
      const headers = new Headers(res.headers);
      headers.set("Cache-Control", "no-store");
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(res.body, { status: res.status, headers });
    } catch (e) {
      console.error("worker:", e?.message);
      return Response.json({ error: "server_error", message: "서버에서 문제가 생겼어요. 잠시 뒤 다시 해 주세요." }, { status: 500 });
    }
  },
  async scheduled(_event, env) {
    await ensureSchema(env.DB);
    await notifyDue(makeDb(env.DB));
  },
};
