// 시험용 가짜 노션 서버. 페이지·표·줄을 메모리에 두고 실제 노션 API(2025-09-03)와 같은 모양으로 답한다.
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const plain = (t) => (t || []).map((x) => ({ type: 'text', text: { content: x.text.content }, plain_text: x.text.content }));
const boom = (status, code, message) => Object.assign(new Error(message), { status, code });

export function fakeNotion({ token = 'ntn_TESTTOKEN_TESTTOKEN_1234' } = {}) {
  const pages = new Map(); const sources = new Map(); const calls = []; const fail = [];
  let clock = Date.now();
  let hideNewSources = false; // 방금 만든 표가 검색에 늦게 나오는 것을 흉내 낸다
  const addPage = (title, parent = { type: 'workspace', workspace: true }) => {
    const p = { object: 'page', id: randomUUID(), created_time: new Date().toISOString(), in_trash: false, parent, properties: { title: { id: 'title', type: 'title', title: plain([{ text: { content: title } }]) } } };
    pages.set(p.id, p);
    return p;
  };
  const blank = (type) => ({ number: null, date: null, relation: [], select: null, checkbox: false, title: [] }[type]);
  const setProps = (page, src, values) => {
    for (const [name, v] of Object.entries(values || {})) {
      const real = name === 'title' ? Object.keys(src.properties).find((n) => src.properties[n].type === 'title') : name;
      const type = src.properties[real]?.type;
      if (!type) throw boom(400, 'validation_error', `${name} is not a property that exists.`);
      if (!(type in v)) throw boom(400, 'validation_error', `${name} is expected to be ${type}.`);
      if (type === 'number' && v.number !== null && typeof v.number !== 'number') throw boom(400, 'validation_error', 'number');
      if (type === 'relation') for (const r of v.relation) if (!pages.has(r.id)) throw boom(404, 'object_not_found', 'relation');
      page.properties[real] = { id: src.properties[real].id, type, [type]: type === 'title' ? plain(v.title) : v[type] };
    }
  };
  const matches = (page, f) => {
    if (f.and) return f.and.every((x) => matches(page, x));
    if (f.or) return f.or.some((x) => matches(page, x));
    const p = page.properties[f.property];
    if (!p) throw boom(400, 'validation_error', 'filter property ' + f.property);
    if (f.relation) return p.relation.some((r) => r.id === f.relation.contains);
    const v = p.date?.start ?? null;
    if (f.date?.on_or_after) return v != null && v >= f.date.on_or_after;
    if (f.date?.on_or_before) return v != null && v <= f.date.on_or_before;
    throw boom(400, 'validation_error', 'filter');
  };

  const handle = (method, path, query, body) => {
    let m;
    if (method === 'GET' && path === '/users/me') return { object: 'user', type: 'bot' };
    if (method === 'POST' && path === '/search') {
      if (body.filter.value === 'page') return { results: [...pages.values()].filter((p) => !p.hidden) };
      if (body.filter.value === 'data_source') return { results: [...sources.values()].filter((s) => !(hideNewSources && s.fresh)) };
      throw boom(400, 'validation_error', 'search filter');
    }
    if (method === 'POST' && path === '/databases') {
      if (body.parent?.type !== 'page_id' || !pages.has(body.parent.page_id)) throw boom(404, 'object_not_found', 'parent');
      const properties = {};
      let titles = 0;
      for (const [name, def] of Object.entries(body.initial_data_source.properties)) {
        const type = Object.keys(def)[0];
        if (type === 'title') titles++;
        if (type === 'relation' && (!sources.has(def.relation.data_source_id) || !def.relation.single_property)) throw boom(400, 'validation_error', 'relation target');
        properties[name] = { id: type === 'title' ? 'title' : Buffer.from(name).toString('hex').slice(-8), name, ...def, type };
      }
      if (titles !== 1) throw boom(400, 'validation_error', 'needs one title');
      const db = randomUUID();
      const s = { object: 'data_source', id: randomUUID(), title: plain(body.title), properties, in_trash: false, fresh: true, parent: { type: 'database_id', database_id: db }, database_parent: body.parent };
      sources.set(s.id, s);
      return { object: 'database', id: db, data_sources: [{ id: s.id, name: s.title[0].plain_text }] };
    }
    if ((m = /^\/data_sources\/([^/]+)(\/query)?$/.exec(path))) {
      const src = sources.get(m[1]);
      if (!src) throw boom(404, 'object_not_found', 'data source');
      if (method === 'GET') return src;
      let rows = [...pages.values()].filter((p) => p.parent.data_source_id === src.id && !p.in_trash && (!body.filter || matches(p, body.filter)));
      rows.sort((a, b) => (a.created_time < b.created_time ? -1 : 1));
      const start = Number(body.start_cursor || 0); const size = body.page_size || 100;
      const only = query.getAll('filter_properties');
      const results = rows.slice(start, start + size).map((p) => (only.length ? { ...p, properties: Object.fromEntries(Object.entries(p.properties).filter(([, v]) => only.includes(v.id))) } : p));
      const more = start + size < rows.length;
      return { results, has_more: more, next_cursor: more ? String(start + size) : null };
    }
    if (method === 'POST' && path === '/pages') {
      const src = sources.get(body.parent?.data_source_id);
      if (!src) throw boom(404, 'object_not_found', 'data source');
      const page = { object: 'page', id: randomUUID(), created_time: new Date(Math.max(Date.now(), ++clock)).toISOString(), in_trash: false, hidden: false, parent: { type: 'data_source_id', data_source_id: src.id }, properties: {} };
      for (const [name, p] of Object.entries(src.properties)) page.properties[name] = { id: p.id, type: p.type, [p.type]: blank(p.type) };
      setProps(page, src, body.properties);
      pages.set(page.id, page);
      return page;
    }
    if ((m = /^\/pages\/([^/]+)$/.exec(path))) {
      const page = pages.get(m[1]);
      if (!page) throw boom(404, 'object_not_found', 'page');
      if (method === 'PATCH') {
        setProps(page, sources.get(page.parent.data_source_id), body.properties);
        if (body.in_trash) page.in_trash = true;
      }
      return page;
    }
    throw boom(400, 'invalid_request_url', `${method} ${path}`);
  };

  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const u = new URL(req.url, 'http://x');
    const body = raw ? JSON.parse(raw) : {};
    calls.push({ method: req.method, path: u.pathname, body });
    const send = (status, out) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out)); };
    try {
      if (req.headers.authorization !== `Bearer ${token}`) throw boom(401, 'unauthorized', 'API token is invalid.');
      if (req.headers['notion-version'] !== '2025-09-03') throw boom(400, 'missing_version', 'version');
      const f = fail.shift(); if (f) throw boom(f, f === 429 ? 'rate_limited' : 'x', 'x');
      send(200, handle(req.method, u.pathname, u.searchParams, body));
    } catch (e) { send(e.status || 500, { object: 'error', status: e.status || 500, code: e.code || 'error', message: e.message }); }
  });
  /** 표 이름으로 줄을 사람이 읽기 쉽게 */
  const rows = (name) => {
    const src = [...sources.values()].filter((s) => s.title[0].plain_text === name).pop();
    return [...pages.values()].filter((p) => src && p.parent.data_source_id === src.id && !p.in_trash).map((p) => Object.fromEntries(Object.entries(p.properties).map(([n, v]) => {
      const x = v[v.type];
      return [n, v.type === 'title' ? x.map((t) => t.plain_text).join('') : v.type === 'date' ? x?.start ?? null : v.type === 'select' ? x?.name ?? null
        : v.type === 'relation' ? (x[0] ? pages.get(x[0].id).properties['이름'].title[0].plain_text : null) : x];
    })));
  };
  return {
    token, pages, sources, calls, fail, addPage, rows, hideNew(v) { hideNewSources = v; },
    listen: (port = 0) => new Promise((r) => server.listen(port, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}
