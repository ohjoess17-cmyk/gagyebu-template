// 노션을 가계부 저장소로 쓰는 공통 코드. 앱(notion.mjs)과 단축어(record.mjs)가 함께 쓴다.
// 노션 토큰과 표 번호는 서버의 설정 표(notion_settings)에만 있고, 여기 코드에는 없다.
export const NOTION_VERSION = "2025-09-03";
const API = "https://api.notion.com/v1";

// 표마다 읽고 쓰는 열 이름과 종류 (제목 열은 이름과 상관없이 'title'로 다룬다)
export const COLUMNS = {
  variable: { "지출액": "number", "지출일": "date", "카테고리": "relation", "결제방식": "relation", "작성자": "select", "체크박스": "checkbox" },
  fixedVar: { "지출금액": "number", "지출일": "date", "카테고리": "relation", "결제방식": "relation", "작성자": "select" },
  fixed: { "금액": "number", "결제일": "date", "지출시작일": "date", "카테고리": "relation", "결제방식": "relation" },
  categories: { "목표예산": "number" },
  methods: {},
  incomes: { "금액": "number", "수입일": "date" },
};

export class NotionError extends Error {
  constructor(code, status, message) {
    super(message || code);
    this.code = code;
    this.status = status;
  }
}

/** 노션 API를 부르는 작은 도구: 동시에 3개까지만, 잠깐 막히면(429 등) 기다렸다 다시 */
export function makeNotion({ token, ds, api, fetchImpl, sleep, props, maxConcurrent = 3 }) {
  const base = api || API;
  const DS = ds ?? {}; // 우리 집 노션 표들의 번호 { variable: '…', … }
  const doFetch = fetchImpl ?? ((...a) => fetch(...a));
  const wait = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let active = 0;
  const waiters = [];
  const acquire = () => {
    if (active < maxConcurrent) { active++; return Promise.resolve(); }
    return new Promise((r) => waiters.push(r));
  };
  const release = () => { const next = waiters.shift(); if (next) next(); else active--; };
  let filterProps = props && typeof props === "object" ? props : null;
  const stats = { requests: 0, retries: 0 };

  async function request(method, path, body) {
    // 새 줄 만들기는 두 번 만들어질 수 있어서, 확실히 안 들어간 경우(429)에만 다시 보낸다
    const safeToRepeat = !(method === "POST" && path === "/pages");
    await acquire();
    try {
      for (let attempt = 0; ; attempt++) {
        let res;
        stats.requests++;
        try {
          res = await doFetch(base + path, {
            method,
            headers: {
              "Authorization": `Bearer ${token}`,
              "Notion-Version": NOTION_VERSION,
              "Content-Type": "application/json",
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined,
          });
        } catch (_e) {
          if (safeToRepeat && attempt < 2) { stats.retries++; await wait(400 * (attempt + 1)); continue; }
          throw new NotionError("network", 0, "노션에 닿지 못했어요.");
        }
        const busy = res.status === 429 || (safeToRepeat && [502, 503, 504, 529].includes(res.status));
        if (busy && attempt < 4) {
          stats.retries++;
          const after = Number(res.headers.get("retry-after"));
          await wait(Math.min(after > 0 ? after : attempt + 1, 10) * 1000);
          continue;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new NotionError(data.code || `http_${res.status}`, res.status, String(data.message || "").slice(0, 300));
        return data;
      }
    } finally {
      release();
    }
  }

  /** 표의 줄을 끝까지 읽는다 (100줄씩 나눠 온다) */
  async function queryAll(key, { filter, sorts } = {}) {
    const needed = Object.keys(COLUMNS[key]);
    const ids = filterProps && filterProps[key];
    // 필요한 열만 달라고 하면 노션이 다른 수식·롤업을 계산하지 않아 빠르다
    let qs = "";
    if (ids && needed.every((n) => ids[n]) && ids.title) {
      qs = "?" + ["title", ...needed].map((n) => "filter_properties=" + (n === "title" ? ids.title : ids[n])).join("&");
    }
    const run = async (query) => {
      const out = [];
      let cursor;
      do {
        const body = { page_size: 100 };
        if (filter) body.filter = filter;
        if (sorts) body.sorts = sorts;
        if (cursor) body.start_cursor = cursor;
        const data = await request("POST", `/data_sources/${DS[key]}/query${query}`, body);
        out.push(...(data.results ?? []));
        cursor = data.has_more ? data.next_cursor : null;
      } while (cursor && out.length < 5000);
      return out;
    };
    if (!qs) return run("");
    try {
      const rows = await run(qs);
      const first = rows[0];
      const complete = !first || (needed.every((n) => n in (first.properties ?? {})) &&
        Object.values(first.properties ?? {}).some((p) => p.type === "title"));
      if (complete) return rows;
    } catch (e) {
      if (!(e instanceof NotionError) || e.status !== 400) throw e;
    }
    // 열 고르기가 통하지 않으면 그 뒤로는 전부 받아 온다
    filterProps = null;
    return run("");
  }

  return {
    stats,
    ds: DS,
    request,
    queryAll,
    me: () => request("GET", "/users/me"),
    schema: (key) => request("GET", `/data_sources/${DS[key]}`),
    getPage: (id) => request("GET", `/pages/${id}`),
    create: (key, properties) =>
      request("POST", "/pages", { parent: { type: "data_source_id", data_source_id: DS[key] }, properties }),
    update: (id, properties) => request("PATCH", `/pages/${id}`, { properties }),
    async trash(id) {
      try {
        return await request("PATCH", `/pages/${id}`, { in_trash: true });
      } catch (e) {
        if (e instanceof NotionError && e.status === 400) return request("PATCH", `/pages/${id}`, { archived: true });
        throw e;
      }
    },
  };
}

// ── 노션 줄 ↔ 앱이 쓰는 모양 ──
const plain = (list) => (list ?? []).map((t) => t.plain_text ?? t.text?.content ?? "").join("");
export const titleOf = (page) => {
  for (const p of Object.values(page.properties ?? {})) if (p.type === "title") return plain(p.title);
  return "";
};
const num = (page, name) => page.properties?.[name]?.number ?? null;
const day = (page, name) => (page.properties?.[name]?.date?.start ?? "").slice(0, 10) || null;
const rel = (page, name) => page.properties?.[name]?.relation?.[0]?.id ?? null;
const sel = (page, name) => page.properties?.[name]?.select?.name ?? null;
const chk = (page, name) => !!page.properties?.[name]?.checkbox;

const pTitle = (v) => ({ title: v ? [{ type: "text", text: { content: String(v).slice(0, 200) } }] : [] });
const pNum = (v) => ({ number: v == null || v === "" ? null : Number(v) });
const pDate = (v) => ({ date: v ? { start: String(v).slice(0, 10) } : null });
const pRel = (v) => ({ relation: v ? [{ id: String(v) }] : [] });
const pSel = (v) => ({ select: v ? { name: String(v) } : null });
const pChk = (v) => ({ checkbox: !!v });

const pad = (n) => String(n).padStart(2, "0");
const lastDay = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
/** 그 달 안에서 며칠(pay_day)에 해당하는 날짜. 31일이 없는 달은 말일로. */
export const dateInMonth = (ym, d) => `${ym}-${pad(Math.min(Math.max(Number(d) || 1, 1), lastDay(ym)))}`;
export const todayKST = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

const VARIABLE = "변동";
const FIXED_VAR = "고정변동";
const expenseId = (kind, pageId) => (kind === FIXED_VAR ? "g_" : "v_") + pageId;
const splitExpenseId = (id) => {
  const m = /^([vg])_(.+)$/.exec(String(id ?? ""));
  if (!m) throw new NotionError("bad_id", 400, "기록을 찾지 못했어요.");
  return { key: m[1] === "g" ? "fixedVar" : "variable", pageId: m[2] };
};

const mapExpense = (kind) => (p) => ({
  id: expenseId(kind, p.id),
  kind,
  title: titleOf(p),
  amount: num(p, kind === FIXED_VAR ? "지출금액" : "지출액") ?? 0,
  spent_on: day(p, "지출일"),
  category_id: rel(p, "카테고리"),
  payment_method_id: rel(p, "결제방식"),
  author: sel(p, "작성자"),
  checked: kind === VARIABLE ? chk(p, "체크박스") : false,
  memo: null,
  source: "app",
  created_at: p.created_time ?? null,
});
const mapIncome = (p) => ({
  id: p.id,
  title: titleOf(p),
  amount: num(p, "금액") ?? 0,
  received_on: day(p, "수입일"),
  category_id: null,
  author: null,
  memo: null,
  created_at: p.created_time ?? null,
});
const mapFixed = (p) => {
  const start = day(p, "지출시작일");
  const paid = day(p, "결제일");
  const from = start ?? paid;
  return {
    id: p.id,
    name: titleOf(p),
    amount: num(p, "금액") ?? 0,
    pay_day: from ? Number(from.slice(8, 10)) : null,
    category_id: rel(p, "카테고리"),
    payment_method_id: rel(p, "결제방식"),
    start_on: start,
    end_on: null,
    memo: null,
    created_at: p.created_time ?? null,
  };
};
// 노션에는 '마지막으로 이체한 날'(결제일) 하나만 있다. 그 날짜가 든 달을 '이체한 달'로 본다.
const mapPayment = (p) => {
  const paid = day(p, "결제일");
  if (!paid) return null;
  const month = paid.slice(0, 7) + "-01";
  return { id: `${p.id}:${month}`, fixed_expense_id: p.id, month, paid_on: paid, paid_by: "", created_at: p.last_edited_time ?? null };
};
// 저축으로 세는 분류, 손으로 이체하는 결제방식은 이름으로 알아본다 (노션에는 그런 칸이 없어서)
export const isSaving = (name) => String(name).includes("저축");
export const needsTransfer = (name) => String(name).includes("이체");
const mapCategory = (p, i) => {
  const name = titleOf(p);
  return { id: p.id, name, kind: "지출", budget: num(p, "목표예산"), saving: isSaving(name), sort: i + 1, archived: false, memo: null, created_at: p.created_time ?? null };
};
const mapMethod = (p, i) => {
  const name = titleOf(p);
  return { id: p.id, name, needs_transfer: needsTransfer(name), sort: i + 1, archived: false, memo: null, created_at: p.created_time ?? null };
};

const CREATED_ASC = [{ timestamp: "created_time", direction: "ascending" }];
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** 앱의 표 이름으로 읽고 쓰는 저장소. 한 번의 요청 안에서는 같은 표를 한 번만 읽는다. */
export function makeStore(notion) {
  const cache = new Map();
  const once = (key, opts) => {
    const id = key + JSON.stringify(opts ?? {});
    if (!cache.has(id)) cache.set(id, notion.queryAll(key, opts));
    return cache.get(id);
  };
  const forget = () => cache.clear();

  const dateFilter = (prop, filters, column) => {
    const and = [];
    for (const [op, col, val] of filters) {
      if (col !== column || !val) continue;
      if (op === "gte") and.push({ property: prop, date: { on_or_after: val } });
      if (op === "lte") and.push({ property: prop, date: { on_or_before: val } });
      if (op === "eq") and.push({ property: prop, date: { equals: val } });
    }
    return and.length ? { and } : undefined;
  };

  const readers = {
    async expenses(filters) {
      const filter = dateFilter("지출일", filters, "spent_on");
      // 분류로 좁혀 달라고 하면 노션에서 좁혀 받는다 (저축 탭이 열두 달을 읽을 때)
      const only = filters.find(([op, col]) => op === "in" && col === "category_id")?.[2];
      if (Array.isArray(only)) {
        if (!only.length) return [];
        const or = only.slice(0, 50).map((id) => ({ property: "카테고리", relation: { contains: id } }));
        if (filter) filter.and.push({ or });
      }
      const [a, b] = await Promise.all([once("variable", { filter }), once("fixedVar", { filter })]);
      return [...a.map(mapExpense(VARIABLE)), ...b.map(mapExpense(FIXED_VAR))];
    },
    async incomes(filters) {
      return (await once("incomes", { filter: dateFilter("수입일", filters, "received_on") })).map(mapIncome);
    },
    async fixed_expenses() {
      return (await once("fixed")).map(mapFixed);
    },
    async fixed_expense_payments() {
      return (await once("fixed")).map(mapPayment).filter(Boolean);
    },
    async categories() {
      return (await once("categories", { sorts: CREATED_ASC })).map(mapCategory);
    },
    async payment_methods() {
      return (await once("methods", { sorts: CREATED_ASC })).map(mapMethod);
    },
  };

  const matches = (row, filters) =>
    filters.every(([op, col, val]) => {
      const v = row[col];
      if (op === "eq") return v === val;
      if (op === "gte") return v != null && v >= val;
      if (op === "lte") return v != null && v <= val;
      if (op === "in") return Array.isArray(val) && val.includes(v);
      return true;
    });
  const sortRows = (rows, orders) => {
    for (const [col, asc] of [...orders].reverse()) {
      rows.sort((a, b) => {
        const x = a[col], y = b[col];
        const c = x == null ? (y == null ? 0 : 1) : y == null ? -1 : x < y ? -1 : x > y ? 1 : 0;
        return x == null || y == null ? c : c * (asc ? 1 : -1);
      });
    }
    return rows;
  };

  const idOf = (filters) => {
    const hit = filters.find(([op, col]) => op === "eq" && col === "id");
    if (!hit || !hit[2]) throw new NotionError("bad_request", 400, "어느 줄인지 알 수 없어요.");
    return String(hit[2]);
  };

  const expenseProps = (key, v) => {
    const out = {};
    if (has(v, "title")) out.title = pTitle(v.title);
    if (has(v, "amount")) out[key === "fixedVar" ? "지출금액" : "지출액"] = pNum(v.amount);
    if (has(v, "spent_on")) out["지출일"] = pDate(v.spent_on);
    if (has(v, "category_id")) out["카테고리"] = pRel(v.category_id);
    if (has(v, "payment_method_id")) out["결제방식"] = pRel(v.payment_method_id);
    if (has(v, "author")) out["작성자"] = pSel(v.author);
    if (key === "variable" && has(v, "checked")) out["체크박스"] = pChk(v.checked);
    return out;
  };
  const incomeProps = (v) => {
    const out = {};
    if (has(v, "title")) out.title = pTitle(v.title);
    if (has(v, "amount")) out["금액"] = pNum(v.amount);
    if (has(v, "received_on")) out["수입일"] = pDate(v.received_on);
    return out;
  };
  // 노션에는 날짜가 '지출시작일' 하나라서, 그 날짜의 '일'을 매달 결제일로 쓴다
  const fixedProps = async (v, pageId) => {
    const out = {};
    if (has(v, "name")) out.title = pTitle(v.name);
    if (has(v, "amount")) out["금액"] = pNum(v.amount);
    if (has(v, "category_id")) out["카테고리"] = pRel(v.category_id);
    if (has(v, "payment_method_id")) out["결제방식"] = pRel(v.payment_method_id);
    if (has(v, "start_on") || has(v, "pay_day")) {
      let start = v.start_on ?? null;
      let payDay = v.pay_day ?? null;
      if ((!start || payDay == null) && pageId) {
        const now = mapFixed(await notion.getPage(pageId));
        start = start ?? now.start_on;
        payDay = payDay ?? now.pay_day;
      }
      start = start ?? todayKST();
      out["지출시작일"] = pDate(payDay == null ? start : dateInMonth(start.slice(0, 7), payDay));
    }
    return out;
  };
  const nameProps = (v, extra) => {
    const out = {};
    if (has(v, "name")) {
      if (!String(v.name ?? "").trim()) throw new NotionError("bad_request", 400, "이름을 적어 주세요.");
      out.title = pTitle(v.name);
    }
    return { ...out, ...extra };
  };

  const writers = {
    expenses: {
      insert: (v) => {
        const key = v.kind === FIXED_VAR ? "fixedVar" : "variable";
        return notion.create(key, expenseProps(key, v));
      },
      update: (id, v) => {
        const { key, pageId } = splitExpenseId(id);
        return notion.update(pageId, expenseProps(key, v));
      },
      delete: (id) => notion.trash(splitExpenseId(id).pageId),
    },
    incomes: {
      insert: (v) => notion.create("incomes", incomeProps(v)),
      update: (id, v) => notion.update(id, incomeProps(v)),
      delete: (id) => notion.trash(id),
    },
    fixed_expenses: {
      insert: async (v) => notion.create("fixed", await fixedProps(v, null)),
      update: async (id, v) => notion.update(id, await fixedProps(v, id)),
      delete: (id) => notion.trash(id),
    },
    fixed_expense_payments: {
      // '이체함' = 그 고정지출의 결제일을 그 달 날짜로 적는다
      insert: (v) => {
        const month = String(v.month ?? "").slice(0, 7);
        const paid = String(v.paid_on ?? "").slice(0, 10);
        if (!v.fixed_expense_id || !/^\d{4}-\d{2}$/.test(month)) throw new NotionError("bad_request", 400, "어느 달 이체인지 알 수 없어요.");
        const date = paid.slice(0, 7) === month ? paid : dateInMonth(month, 31);
        return notion.update(String(v.fixed_expense_id), { "결제일": pDate(date) });
      },
      update: () => { throw new NotionError("bad_request", 400, "이체 표시는 고칠 수 없어요."); },
      // '취소' = 결제일을 비운다
      delete: (id) => notion.update(String(id).split(":")[0], { "결제일": pDate(null) }),
    },
    categories: {
      insert: (v) => notion.create("categories", nameProps(v, has(v, "budget") ? { "목표예산": pNum(v.budget) } : {})),
      update: (id, v) => notion.update(id, nameProps(v, has(v, "budget") ? { "목표예산": pNum(v.budget) } : {})),
      delete: (id) => notion.trash(id),
    },
    payment_methods: {
      insert: (v) => notion.create("methods", nameProps(v, {})),
      update: (id, v) => notion.update(id, nameProps(v, {})),
      delete: (id) => notion.trash(id),
    },
  };

  /** 앱이 보낸 한 가지 요청을 처리한다 */
  async function run(q) {
    const table = String(q?.table ?? "");
    const filters = Array.isArray(q?.filters) ? q.filters : [];
    const orders = Array.isArray(q?.orders) ? q.orders : [];
    if (!readers[table]) throw new NotionError("bad_request", 400, "노션에 없는 표예요.");
    if (q.op === "select") {
      const rows = (await readers[table](filters)).filter((r) => matches(r, filters));
      return sortRows(rows, orders);
    }
    const w = writers[table];
    if (q.op === "insert") {
      const list = Array.isArray(q.values) ? q.values : [q.values];
      if (list.length > 60) throw new NotionError("bad_request", 400, "한 번에 너무 많아요.");
      await Promise.all(list.map((v) => w.insert(v ?? {})));
    } else if (q.op === "update") {
      await w.update(idOf(filters), q.values ?? {});
    } else if (q.op === "delete") {
      await w.delete(idOf(filters));
    } else {
      throw new NotionError("bad_request", 400, "할 수 없는 요청이에요.");
    }
    forget();
    return null;
  }

  return { run, readers, writers, forget };
}

/** 연결 점검: 토큰이 맞는지, 표마다 닿는지, 필요한 열이 있는지, 이번 달 숫자가 읽히는지 */
export async function selfTest(notion, today = todayKST()) {
  const summary = { ok: false, month: today.slice(0, 7), missing: [], errors: [], counts: {} };
  const props = {};
  try {
    const me = await notion.me();
    summary.bot = me?.type === "bot";
  } catch (e) {
    summary.errors.push({ at: "token", code: e.code ?? "error", status: e.status ?? 0 });
    return { summary, props: null };
  }
  await Promise.all(Object.keys(COLUMNS).map(async (key) => {
    try {
      const schema = await notion.schema(key);
      const found = schema.properties ?? {};
      props[key] = {};
      for (const [name, p] of Object.entries(found)) if (p.type === "title") props[key].title = p.id;
      for (const [name, type] of Object.entries(COLUMNS[key])) {
        if (!found[name] || found[name].type !== type) summary.missing.push(`${key}.${name}`);
        else props[key][name] = found[name].id;
      }
    } catch (e) {
      summary.errors.push({ at: key, code: e.code ?? "error", status: e.status ?? 0, message: String(e.message ?? "").slice(0, 200) });
    }
  }));
  if (summary.errors.length || summary.missing.length) return { summary, props: null };
  try {
    const store = makeStore(notion);
    const ym = today.slice(0, 7);
    const range = [["gte", "spent_on", `${ym}-01`], ["lte", "spent_on", dateInMonth(ym, 31)]];
    const [expenses, fixed, categories, methods, incomes] = await Promise.all([
      store.run({ table: "expenses", op: "select", filters: range }),
      store.run({ table: "fixed_expenses", op: "select" }),
      store.run({ table: "categories", op: "select" }),
      store.run({ table: "payment_methods", op: "select" }),
      store.run({ table: "incomes", op: "select", filters: [["gte", "received_on", `${ym}-01`], ["lte", "received_on", dateInMonth(ym, 31)]] }),
    ]);
    const variable = expenses.filter((e) => e.kind === VARIABLE);
    summary.counts = {
      variable: variable.length,
      variable_sum: variable.reduce((n, e) => n + Number(e.amount || 0), 0),
      fixed_var: expenses.length - variable.length,
      fixed: fixed.length,
      categories: categories.length,
      saving_categories: categories.filter((c) => c.saving).length,
      methods: methods.length,
      transfer_methods: methods.filter((m) => m.needs_transfer).length,
      incomes: incomes.length,
    };
    summary.ok = true;
  } catch (e) {
    summary.errors.push({ at: "read", code: e.code ?? "error", status: e.status ?? 0, message: String(e.message ?? "").slice(0, 200) });
  }
  return { summary, props: summary.ok ? props : null };
}

/** 서버 설정 표에서 노션 연결 상태를 읽는다. 토큰은 이 함수 밖으로 summary에 싣지 않는다. */
export async function loadSettings(admin) {
  const { data, error } = await admin.from("notion_settings").select("*").eq("id", 1).maybeSingle();
  if (error) throw new Error("settings: " + error.message);
  const token = data?.token || null;
  return { token, connected: !!token, ready: !!(token && data.use_notion && data.ok), props: data?.props ?? null, ds: data?.ds ?? null, page_id: data?.page_id ?? null };
}
