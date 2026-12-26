// D1(SQLite) 데이터베이스를 다루는 작은 도구. from(표).select().eq(…) 처럼 이어 쓴다.
// 표와 열 이름은 schema.mjs에 있는 것만 받고, 값은 모두 자리표(?)로 넘겨서 SQL이 섞여 들어갈 수 없다.
import { SCHEMA_VERSION, schemaSql, TABLES } from "./schema.mjs";

const OPS = { eq: "=", gt: ">", gte: ">=", lt: "<", lte: "<=" };

const encode = (type, v) => {
  if (v === undefined || v === null) return null;
  if (type === "bool") return v ? 1 : 0;
  if (type === "json") return JSON.stringify(v);
  if (type === "int" || type === "real") return v === "" ? null : Number(v);
  return String(v);
};
const decodeRow = (cols, row) => {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    const type = cols[k]?.[0];
    out[k] = v === null ? null : type === "bool" ? !!v : type === "json" ? JSON.parse(v) : v;
  }
  return out;
};

class Query {
  constructor(d1, table) {
    if (!Object.hasOwn(TABLES, table)) throw new Error("unknown table: " + table);
    this.d1 = d1; this.table = table; this.cols = TABLES[table];
    this.op = "select"; this.fields = "*"; this.where = []; this.args = []; this.orders = []; this.returning = false; this.one = null;
  }
  col(c) {
    if (!Object.hasOwn(this.cols, c)) throw new Error(`unknown column: ${this.table}.${c}`);
    return `"${c}"`;
  }
  select(fields = "*") {
    this.fields = fields === "*" ? "*" : fields.split(",").map((f) => this.col(f.trim())).join(", ");
    if (this.op !== "select") this.returning = true;
    return this;
  }
  insert(v) { this.op = "insert"; this.values = v; return this; }
  upsert(v) { this.op = "upsert"; this.values = v; return this; }
  update(v) { this.op = "update"; this.values = v; return this; }
  delete() { this.op = "delete"; return this; }
  filter(op, c, v) { this.where.push(`${this.col(c)} ${OPS[op]} ?`); this.args.push(encode(this.cols[c][0], v)); return this; }
  eq(c, v) { return this.filter("eq", c, v); }
  gt(c, v) { return this.filter("gt", c, v); }
  gte(c, v) { return this.filter("gte", c, v); }
  lt(c, v) { return this.filter("lt", c, v); }
  lte(c, v) { return this.filter("lte", c, v); }
  is(c, v) { if (v !== null) throw new Error("is: null only"); this.where.push(`${this.col(c)} is null`); return this; }
  like(c, p) { this.where.push(`${this.col(c)} like ?`); this.args.push(p); return this; }
  in(c, list) {
    if (!list.length) { this.where.push("0"); return this; }
    this.where.push(`${this.col(c)} in (${list.map(() => "?").join(", ")})`);
    this.args.push(...list.map((v) => encode(this.cols[c][0], v)));
    return this;
  }
  order(c, o = {}) {
    // 빈 값은 늘 맨 뒤에 둔다
    this.orders.push(`${this.col(c)} is null, ${this.col(c)} ${o.ascending === false ? "desc" : "asc"}`);
    return this;
  }
  limit(n) { this.lim = [n, 0]; return this; }
  range(a, b) { this.lim = [b - a + 1, a]; return this; }
  maybeSingle() { this.one = "maybe"; return this; }
  single() { this.one = "one"; return this; }

  statements() {
    const t = `"${this.table}"`;
    const where = this.where.length ? " where " + this.where.join(" and ") : "";
    const back = this.returning ? ` returning ${this.fields}` : "";
    if (this.op === "select") {
      const order = this.orders.length ? " order by " + this.orders.join(", ") : "";
      const lim = this.lim ? ` limit ${Number(this.lim[0])} offset ${Number(this.lim[1])}` : "";
      return [this.d1.prepare(`select ${this.fields} from ${t}${where}${order}${lim}`).bind(...this.args)];
    }
    if (this.op === "delete") return [this.d1.prepare(`delete from ${t}${where}${back}`).bind(...this.args)];
    if (this.op === "update") {
      const v = { ...this.values };
      if (this.cols.updated_at && v.updated_at === undefined) v.updated_at = new Date().toISOString();
      const keys = Object.keys(v);
      const set = keys.map((k) => `${this.col(k)} = ?`).join(", ");
      return [this.d1.prepare(`update ${t} set ${set}${where}${back}`).bind(...keys.map((k) => encode(this.cols[k][0], v[k])), ...this.args)];
    }
    const key = Object.keys(this.cols)[0];
    return [].concat(this.values).map((row) => {
      const v = { ...row };
      if (this.cols.id?.[0] === "text" && v.id == null) v.id = crypto.randomUUID();
      if (this.cols.created_at && v.created_at == null) v.created_at = new Date().toISOString();
      if (this.op === "upsert" && this.cols.updated_at && v.updated_at == null) v.updated_at = new Date().toISOString();
      // 비워 보낸 값(undefined)은 빼서 표의 기본값이 들어가게 한다
      const keys = Object.keys(v).filter((k) => v[k] !== undefined);
      const names = keys.map((k) => this.col(k));
      const conflict = this.op === "upsert"
        ? ` on conflict ("${key}") do update set ${names.map((n) => `${n} = excluded.${n}`).join(", ")}`
        : "";
      return this.d1.prepare(`insert into ${t} (${names.join(", ")}) values (${names.map(() => "?").join(", ")})${conflict}${back}`)
        .bind(...keys.map((k) => encode(this.cols[k][0], v[k])));
    });
  }
  async exec() {
    try {
      const stmts = this.statements();
      const results = stmts.length === 1 ? [await stmts[0].all()] : stmts.length ? await this.d1.batch(stmts) : [];
      const rows = results.flatMap((r) => r.results ?? []).map((r) => decodeRow(this.cols, r));
      if (this.op !== "select" && !this.returning) return { data: null, error: null };
      if (this.one === "maybe") return { data: rows[0] ?? null, error: null };
      if (this.one === "one") return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: `expected one row, got ${rows.length}` } };
      return { data: rows, error: null };
    } catch (e) {
      return { data: null, error: { message: String(e?.message ?? e) } };
    }
  }
  then(a, b) { return this.exec().then(a, b); }
}

export const sha256Hex = async (text) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

// 로그인은 폰의 앱이 떠 있는 동안만 쓰인다. 서버 쪽에서는 이레 동안 안 쓰면 끊는다.
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

export function makeDb(d1) {
  const db = {
    from: (table) => new Query(d1, table),
    async startSession(member) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const token = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
      await db.from("sessions").delete().lt("expires_at", new Date().toISOString());
      const { error } = await db.from("sessions").insert({
        token_hash: await sha256Hex(token), member_id: member.id, user_id: member.user_id,
        expires_at: new Date(Date.now() + SESSION_MS).toISOString(),
      });
      if (error) throw new Error("session: " + error.message);
      return token;
    },
    auth: {
      /** 로그인 표(토큰)가 누구 것인지 */
      async getUser(token) {
        if (!/^[0-9a-f]{64}$/.test(String(token ?? ""))) return { data: { user: null }, error: { message: "bad token" } };
        const hash = await sha256Hex(token);
        const { data: row } = await db.from("sessions").select("*").eq("token_hash", hash).maybeSingle();
        if (!row || Date.parse(row.expires_at) < Date.now()) return { data: { user: null }, error: { message: "expired" } };
        if (Date.parse(row.expires_at) - Date.now() < SESSION_MS - 24 * 60 * 60 * 1000) {
          await db.from("sessions").update({ expires_at: new Date(Date.now() + SESSION_MS).toISOString() }).eq("token_hash", hash);
        }
        return { data: { user: { id: row.user_id } }, error: null };
      },
      async signOut(token) { await db.from("sessions").delete().eq("token_hash", await sha256Hex(String(token ?? ""))); },
    },
  };
  return db;
}

/** 표가 아직 없으면 만든다. 설치한 뒤 첫 요청 때 한 번만 일한다. */
let ready = null;
export function ensureSchema(d1) {
  ready ??= (async () => {
    const row = await d1.prepare("select value from app_meta where key = 'schema'").first().catch(() => null);
    if (row?.value === SCHEMA_VERSION) return;
    await d1.batch(schemaSql().map((s) => d1.prepare(s)));
  })().catch((e) => { ready = null; throw e; });
  return ready;
}
