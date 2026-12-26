/* 서버와 이야기하는 작은 도구. 표를 읽고 쓰는 요청을 모아 /api/data 로 보낸다. */
(function () {
  'use strict';
  if (window.GagyebuClient) return;
  const KEY = 'gagyebu.session';
  // 로그인은 앱이 떠 있는 동안만 유지한다. 앱을 완전히 닫았다 열면 다시 Face ID를 묻는다.
  let memory = null;
  const read = () => { try { return JSON.parse(sessionStorage.getItem(KEY)); } catch (e) { return memory; } };
  const write = (s) => {
    memory = s;
    try { if (s) sessionStorage.setItem(KEY, JSON.stringify(s)); else sessionStorage.removeItem(KEY); } catch (e) { /* 무시 */ }
  };
  const listeners = [];
  const tell = (event) => listeners.forEach((cb) => cb(event, read()));

  /** 서버에 요청 하나를 보낸다. 실패하면 화면에 보여 줄 말(userMessage)이 든 오류를 던진다. */
  async function call(path, body) {
    const session = read();
    let res;
    try {
      res = await fetch(`/api/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}) },
        body: JSON.stringify(body || {}),
      });
    } catch (err) {
      const e = new Error('network'); e.code = 'network'; e.userMessage = '서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.'; throw e;
    }
    const out = await res.json().catch(() => ({}));
    if (res.status === 401) { const e = new Error('not authenticated'); e.code = '401'; e.userMessage = out.message; throw e; }
    if (!res.ok) { const e = new Error(out.error || 'failed'); e.code = out.error || 'error'; e.userMessage = out.message || '처리하지 못했어요. 잠시 뒤 다시 해 주세요.'; throw e; }
    return out;
  }

  // 같은 순간에 나온 요청은 한 번에 묶어 보낸다 (화면을 열 때 여러 표를 한꺼번에 읽는다)
  function batcher(send) {
    let queue = [];
    async function flush() {
      const items = queue;
      queue = [];
      try {
        const out = await send(items.map((i) => i.q));
        items.forEach((i, n) => {
          const r = (out.results || [])[n] || { data: null, error: { message: 'no result' } };
          if (r.error) r.error.userMessage = r.error.message;
          i.resolve(r);
        });
      } catch (e) {
        items.forEach((i) => i.resolve({ data: null, error: e }));
      }
    }
    return (q) => new Promise((resolve) => {
      queue.push({ q, resolve });
      if (queue.length === 1) Promise.resolve().then(flush);
    });
  }

  class Query {
    constructor(table, enqueue) { this.enqueue = enqueue; this.q = { table, op: 'select', filters: [], orders: [] }; }
    select() { return this; }
    insert(v) { this.q.op = 'insert'; this.q.values = v; return this; }
    update(v) { this.q.op = 'update'; this.q.values = v; return this; }
    upsert(v) { this.q.op = 'upsert'; this.q.values = v; return this; }
    delete() { this.q.op = 'delete'; return this; }
    eq(c, v) { this.q.filters.push(['eq', c, v]); return this; }
    gte(c, v) { this.q.filters.push(['gte', c, v]); return this; }
    lte(c, v) { this.q.filters.push(['lte', c, v]); return this; }
    in(c, v) { this.q.filters.push(['in', c, v]); return this; }
    order(c, o) { this.q.orders.push([c, !(o && o.ascending === false)]); return this; }
    then(resolve, reject) { return this.enqueue(this.q).then(resolve, reject); }
  }

  const enqueue = batcher((queries) => call('data', { queries }));
  window.GagyebuClient = {
    call, batcher, Query,
    from: (table) => new Query(table, enqueue),
    auth: {
      async getSession() { return { data: { session: read() } }; },
      start(token, userId) { write({ access_token: token, user: { id: userId } }); tell('SIGNED_IN'); },
      async signOut() {
        if (read()) await call('passkey', { action: 'logout' }).catch(() => {});
        write(null); tell('SIGNED_OUT');
      },
      onAuthStateChange(cb) { listeners.push(cb); },
    },
  };
})();
