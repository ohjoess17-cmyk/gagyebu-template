// 앱 화면이 데이터베이스를 읽고 쓰는 입구. 로그인한 구성원만 쓸 수 있고, 여기 적힌 표와 열만 닿는다.
const FULL = ["categories", "payment_methods", "expenses", "fixed_expenses", "fixed_expense_payments", "incomes",
  "savings_products", "savings_records", "wishlist", "family_events", "accounts", "month_notes"];
// 읽기만 되는 표: 보여 줄 열과, 내 것만 보이게 하는 열
const READ = {
  members: { fields: "id,name,user_id" },
  passkeys: { fields: "id,device_name,created_at,last_used_at", own: "user_id" },
  shortcut_tokens: { fields: "id,created_at,last_used_at", own: "user_id" },
};
const FILTERS = ["eq", "gt", "gte", "lt", "lte", "in"];

export const makeData = ({ db }) => {
  const one = async (q, member, names) => {
    const table = String(q?.table ?? "");
    const op = String(q?.op ?? "select");
    const read = Object.hasOwn(READ, table) ? READ[table] : null;
    if (!read && !FULL.includes(table)) throw new Error("table");
    if (read && op !== "select") throw new Error("read only");
    const list = (v) => (Array.isArray(v) ? v : []);
    const checked = (values) => {
      for (const v of [].concat(values)) {
        if (!v || typeof v !== "object") throw new Error("values");
        for (const k of ["author", "paid_by"]) if (v[k] !== undefined && !names.includes(v[k])) throw new Error("author");
      }
      return values;
    };
    const query = db.from(table);
    if (op === "select") query.select(read ? read.fields : "*");
    else if (op === "insert") {
      if (list(q.values).length > 60) throw new Error("too many");
      query.insert(checked(q.values));
    } else if (op === "upsert") {
      if (table !== "month_notes") throw new Error("upsert");
      query.upsert(checked(q.values));
    } else if (op === "update") query.update(checked(q.values));
    else if (op === "delete") query.delete();
    else throw new Error("op");
    for (const [f, col, val] of list(q.filters)) {
      if (!FILTERS.includes(f)) throw new Error("filter");
      query[f](String(col), val);
    }
    // 어느 줄인지 정하지 않은 고치기·지우기는 받지 않는다
    if (["update", "delete"].includes(op) && !list(q.filters).some(([f, col]) => f === "eq" && col === "id")) throw new Error("no id");
    if (read?.own) query.eq(read.own, member.user_id);
    for (const [col, asc] of list(q.orders)) query.order(String(col), { ascending: asc !== false });
    return query;
  };

  return async (req) => {
    const json = (status, body) => Response.json(body, { status });
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data } = await db.auth.getUser(token);
    const { data: members } = await db.from("members").select("*");
    const member = data?.user && members?.find((m) => m.user_id === data.user.id);
    if (!member) return json(401, { error: "unauthorized", message: "로그인이 필요해요." });
    const body = (await req.json().catch(() => null)) ?? {};
    const queries = Array.isArray(body.queries) ? body.queries.slice(0, 30) : [];
    const names = members.map((m) => m.name);
    const results = [];
    for (const q of queries) {
      let r;
      try { r = await one(q, member, names); } catch (e) { r = { data: null, error: { message: String(e?.message) } }; }
      if (r.error) {
        console.error("data:", q?.table, q?.op, r.error.message);
        const message = /UNIQUE/i.test(r.error.message) ? "같은 이름이 이미 있어요." : "처리하지 못했어요. 값을 확인해 주세요.";
        r = { data: null, error: { code: "bad_request", message } };
      }
      results.push(r);
    }
    return json(200, { results });
  };
};
