// 설치 시험용 가짜 Cloudflare. 설치 프로그램과 wrangler가 부르는 것만 흉내 낸다.
import http from 'node:http';

export const fakeCloudflare = async (start = {}) => {
  const st = { accounts: 1, sub: null, bindings: null, db: [], tables: [], uploads: 0, code: null, ...start };
  const listen = (fn) => new Promise((r) => { const s = http.createServer(fn).listen(0, '127.0.0.1', () => r(s)); });
  const api = await listen(async (q, r) => {
    const parts = []; for await (const c of q) parts.push(c);
    const body = Buffer.concat(parts);
    const p = new URL(q.url, 'http://x').pathname.replace(/^\/accounts\/[^/]+(?=\/)/, '');
    const send = (result, status = 200, error) => {
      r.writeHead(status, { 'Content-Type': 'application/json' });
      r.end(JSON.stringify({ success: !error, result, errors: error ? [error] : [], messages: [], result_info: { page: 1, per_page: 100, count: 1, total_count: 1, total_pages: 1 } }));
    };
    const none = () => send(null, 404, { code: 10007, message: 'This Worker does not exist on your account.' });
    const accounts = Array.from({ length: st.accounts }, (_, i) => ({ id: 'abcdef'[i].repeat(32), name: `집 ${i + 1}` }));
    if (p === '/user') return send({ id: 'u', email: 'home@example.com' });
    if (p === '/user/tokens/verify') return send({ id: 't', status: 'active' });
    if (p === '/accounts') return send(accounts);
    if (p === '/memberships') return send(accounts.map((account) => ({ id: account.id, account })));
    if (p === '/workers/subdomain') {
      if (q.method !== 'PUT') return st.sub ? send({ subdomain: st.sub }) : send(null, 404, { code: 10007, message: 'no subdomain' });
      const { subdomain } = JSON.parse(body);
      if (subdomain === 'taken') return send(null, 409, { code: 10031, message: 'Subdomain is unavailable' });
      st.sub = subdomain; return send({ subdomain });
    }
    if (/^\/d1\/database\/[^/]+\/query$/.test(p)) return send([{ success: true, results: st.tables.map((name) => ({ name })) }]);
    if (p === '/d1/database' && q.method === 'POST') { st.db.push({ uuid: '11111111-2222-3333-4444-555555555555', name: JSON.parse(body).name }); return send(st.db.at(-1)); }
    if (p === '/d1/database') return send(st.db);
    if (/^\/d1\/database\//.test(p)) return send(st.db[0]);
    if (/\/assets-upload-session$/.test(p)) return send({ jwt: 'h.' + Buffer.from('{"exp":9999999999}').toString('base64url') + '.s', buckets: [Object.values(JSON.parse(body).manifest).map((m) => m.hash)] });
    if (p === '/workers/assets/upload') return send({ jwt: 'done' }, 201);
    if (/\/scripts\/gagyebu\/settings$/.test(p)) return st.bindings ? send({ bindings: st.bindings }) : none();
    if (/^\/workers\/services\/gagyebu$/.test(p)) return st.bindings ? send({ id: 'gagyebu', default_environment: { environment: 'production', script: { last_deployed_from: 'wrangler' } } }) : none();
    if (/\/scripts\/gagyebu\/secrets$/.test(p)) return st.bindings ? send(st.bindings.filter((b) => b.type === 'secret_text')) : none();
    if (/\/scripts\/gagyebu\/subdomain$|^\/workers\/workers\/gagyebu$/.test(p)) return send({ enabled: true, previews_enabled: false, subdomain: { enabled: true, previews_enabled: false } });
    if (/\/schedules$/.test(p)) { if (q.method === 'PUT') st.crons = JSON.parse(body).map((c) => c.cron); return send({ schedules: [] }); }
    if (/\/deployments$/.test(p)) return send({ deployments: [], items: [] });
    if ((/\/scripts\/gagyebu$/.test(p) && q.method === 'PUT') || (/\/scripts\/gagyebu\/versions$/.test(p) && q.method === 'POST')) {
      if (st.failUpload) return send(null, 400, { code: 10021, message: 'upload failed for the test' });
      const meta = JSON.parse(body.toString('latin1').match(/name="metadata"[\s\S]*?\r\n\r\n([\s\S]*?)\r\n--/)[1]);
      const d1 = meta.bindings.find((b) => b.type === 'd1'), secret = meta.bindings.find((b) => b.type === 'secret_text');
      const kept = (meta.keep_bindings || []).includes('secret_text') ? (st.bindings || []).filter((b) => b.type === 'secret_text') : [];
      st.bindings = [{ name: 'DB', type: 'd1', database_id: d1.database_id || d1.id }, ...(secret ? [{ name: 'SETUP_CODE', type: 'secret_text' }] : kept)];
      if (secret) st.code = secret.text;
      st.uploads += 1;
      return send({ id: 'gagyebu', etag: 'e', startup_time_ms: 3, deployment_id: 'd', version_id: 'v', resources: { script: { etag: 'e' } } });
    }
    return send(null, 404, { code: 7003, message: `not in the fake: ${q.method} ${p}` });
  });
  const app = await listen((q, r) => { r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify({ setup_needed: !st.used, code_ready: true })); });
  return { st, api: `http://127.0.0.1:${api.address().port}`, app: `http://127.0.0.1:${app.address().port}`, close: () => { for (const s of [api, app]) { s.closeAllConnections(); s.close(); } } };
};
