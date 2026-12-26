// 노션에 가계부 표를 만들고, 앱에 적어 둔 기록을 그리로 옮긴다.
// 쓰는 사람은 빈 노션 페이지에 연결을 추가하고 토큰만 넣으면 된다. 서식을 따로 복사할 필요가 없다.
import { COLUMNS, makeStore, NotionError } from "./notion-core.mjs";

const NUM = { number: { format: "won" } };
const DATE = { date: {} };
const title = (name) => ({ [name]: { title: {} } });
const link = (id) => ({ relation: { data_source_id: id, single_property: {} } });

/** 만드는 순서대로: 카테고리와 결제방식이 먼저 있어야 다른 표가 그 표를 가리킬 수 있다 */
const SHEETS = [
  ["categories", "카테고리", "🏷️", () => ({ ...title("이름"), "목표예산": NUM })],
  ["methods", "결제방식", "💳", () => title("이름")],
  ["variable", "변동지출", "🛒", (ds, names) => ({ ...title("내용"), "지출액": NUM, "지출일": DATE, "카테고리": link(ds.categories), "결제방식": link(ds.methods), "작성자": who(names), "체크박스": { checkbox: {} } })],
  ["fixedVar", "고정지출(변동금액)", "💡", (ds, names) => ({ ...title("내용"), "지출금액": NUM, "지출일": DATE, "카테고리": link(ds.categories), "결제방식": link(ds.methods), "작성자": who(names) })],
  ["fixed", "고정지출(고정금액)", "🏠", (ds) => ({ ...title("이름"), "금액": NUM, "지출시작일": DATE, "결제일": DATE, "카테고리": link(ds.categories), "결제방식": link(ds.methods) })],
  ["incomes", "수입", "💰", () => ({ ...title("내용"), "금액": NUM, "수입일": DATE })],
];
const COLORS = ["blue", "pink", "green", "orange"];
const who = (names) => ({ select: { options: names.map((name, i) => ({ name, color: COLORS[i % COLORS.length] })) } });
const plain = (list) => (list ?? []).map((t) => t.plain_text ?? t.text?.content ?? "").join("").trim();
const say = (message, code = "bad_request") => new NotionError(code, 400, message);

const pageTitle = (p) => {
  for (const v of Object.values(p.properties ?? {})) if (v.type === "title") return plain(v.title);
  return "";
};
const dashless = (id) => String(id ?? "").replace(/-/g, "").toLowerCase();

/** 노션 페이지 링크에서 페이지 번호를 꺼낸다 */
export function pageIdFrom(link) {
  const path = String(link ?? "").split(/[?#]/)[0];
  const m = /([0-9a-f]{32})\/?$/i.exec(path.replace(/-/g, ""));
  return m ? m[1].toLowerCase().replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5") : null;
}

const fits = (key, source) => Object.entries(COLUMNS[key]).every(([name, type]) => source.properties?.[name]?.type === type);

/** 연결이 볼 수 있는 것 가운데 가계부를 둘 페이지와, 이미 만들어 둔 표를 찾는다 */
async function look(notion, pageLink) {
  const search = async (value) => (await notion.request("POST", "/search", { filter: { property: "object", value }, page_size: 100 })).results ?? [];
  const [sources, pages] = await Promise.all([search("data_source"), search("page")]);
  // 이미 있는 가계부 표: 이름과 열이 모두 맞는 것만, 들어 있는 페이지별로 모은다
  const groups = new Map();
  for (const s of sources) {
    const sheet = SHEETS.find(([, name]) => name === plain(s.title));
    const home = s.database_parent?.page_id;
    if (!sheet || !home || s.in_trash || s.archived || !fits(sheet[0], s)) continue;
    if (!groups.has(home)) groups.set(home, {});
    groups.get(home)[sheet[0]] ??= s.id;
  }
  if (pageLink) {
    const id = pageIdFrom(pageLink);
    if (!id) throw say("노션 페이지 링크가 아니에요. 페이지의 ••• → 링크 복사로 복사한 것을 넣어 주세요.");
    try {
      await notion.getPage(id);
    } catch (e) {
      if (e.status === 404) throw say("그 페이지에 연결이 추가돼 있지 않아요. 페이지 오른쪽 위 ••• → 연결에서 추가해 주세요.");
      throw e;
    }
    const home = [...groups.keys()].find((k) => dashless(k) === dashless(id));
    return { page_id: id, ds: home ? groups.get(home) : {} };
  }
  const full = [...groups].filter(([, ds]) => SHEETS.every(([key]) => ds[key]));
  if (full.length === 1) return { page_id: full[0][0], ds: full[0][1] };
  if (full.length > 1) throw say("가계부가 든 페이지가 둘 이상 보여요. 쓸 페이지의 링크를 아래 칸에 넣어 주세요.");
  // 표 안의 줄이나 다른 페이지에 딸린 페이지는 빼고, 직접 연결해 준 페이지만 본다
  const ids = new Set(pages.map((p) => dashless(p.id)));
  let homes = pages.filter((p) => !p.in_trash && !p.archived &&
    !["data_source_id", "database_id"].includes(p.parent?.type) && !(p.parent?.type === "page_id" && ids.has(dashless(p.parent.page_id))));
  if (homes.length > 1) {
    const named = homes.filter((p) => pageTitle(p).includes("가계부"));
    if (named.length === 1) homes = named;
  }
  if (!homes.length) throw say("노션에서 가계부를 둘 페이지를 찾지 못했어요. 빈 페이지에 이 연결을 추가했는지 확인하고, 방금 추가했다면 1분 뒤에 다시 하거나 아래 칸에 페이지 링크를 넣어 주세요.", "no_page");
  if (homes.length > 1) throw say("이 연결로 보이는 페이지가 여럿이에요. 가계부를 둘 페이지의 링크를 아래 칸에 넣어 주세요.", "many_pages");
  return { page_id: homes[0].id, ds: groups.get(homes[0].id) ?? {} };
}

/** 빠진 표만 만든다. 만들 때마다 save로 적어 두어서, 중간에 끊겨도 이어서 할 수 있다. */
export async function prepare(notion, { pageLink, names, saved, save }) {
  const found = await look(notion, pageLink);
  const ds = { ...found.ds };
  if (saved?.ds && dashless(saved.page_id) === dashless(found.page_id)) {
    // 방금 만든 표는 노션 검색에 늦게 나온다. 적어 둔 번호가 아직 살아 있으면 그대로 쓴다.
    await Promise.all(Object.entries(saved.ds).filter(([k]) => !ds[k] && COLUMNS[k]).map(async ([k, id]) => {
      const s = await notion.request("GET", `/data_sources/${id}`).catch((e) => { if (e.status === 404) return null; throw e; });
      if (s && !s.in_trash && !s.archived && fits(k, s)) ds[k] = id;
    }));
  }
  let made = 0;
  for (const [key, name, emoji, props] of SHEETS) {
    if (ds[key]) continue;
    const out = await notion.request("POST", "/databases", {
      parent: { type: "page_id", page_id: found.page_id },
      title: [{ type: "text", text: { content: name } }],
      icon: { type: "emoji", emoji },
      initial_data_source: { properties: props(ds, names) },
    });
    const id = out.data_sources?.[0]?.id;
    if (!id) throw new NotionError("no_data_source", 502, "created database has no data source");
    ds[key] = id;
    made++;
    await save({ page_id: found.page_id, ds });
  }
  return { page_id: found.page_id, ds, made };
}

const BATCH = 20; // 한 번의 요청에서 옮기는 줄 수 (무료 요금제는 요청 하나에 바깥 연결이 50번까지)

/** 앱에 적어 둔 분류·결제방식·기록을 노션으로 옮긴다. 남은 줄이 0이 될 때까지 앱이 여러 번 부른다. */
export async function move(notion, db) {
  const all = async (table) => { const { data, error } = await db.from(table).select("*").order("created_at"); if (error) throw new Error(error.message); return data; };
  const [cats, methods, fixed, expenses, incomes, payments, moved] = await Promise.all(
    ["categories", "payment_methods", "fixed_expenses", "expenses", "incomes", "fixed_expense_payments"].map(all)
      .concat(db.from("notion_moved").select("*").then((r) => r.data ?? [])));
  const map = new Map(moved.map((m) => [m.key, m.page_id]));
  const store = makeStore(notion);
  const mark = async (key, page_id) => {
    map.set(key, page_id);
    const { error } = await db.from("notion_moved").upsert({ key, page_id });
    if (error) throw new Error(error.message);
  };
  // 노션의 카테고리에는 수입 칸이 없어서 지출 분류만 옮긴다
  const names = [
    ...cats.filter((c) => c.kind === "지출" && !c.archived).sort((a, b) => a.sort - b.sort).map((r) => ({ table: "categories", r })),
    ...methods.filter((m) => !m.archived).sort((a, b) => a.sort - b.sort).map((r) => ({ table: "payment_methods", r })),
  ].filter((x) => !map.has(`${x.table}:${x.r.id}`));
  if (names.length) {
    // 노션에 같은 이름이 이미 있으면 새로 만들지 않고 그것과 짝짓는다
    const have = { categories: await store.run({ table: "categories", op: "select" }), payment_methods: await store.run({ table: "payment_methods", op: "select" }) };
    const todo = [];
    for (const x of names) {
      const same = have[x.table].find((r) => r.name === x.r.name);
      if (same) await mark(`${x.table}:${x.r.id}`, same.id); else todo.push(x);
    }
    // 노션은 만든 순서대로 보여 주므로 하나씩 차례로 만든다
    for (const x of todo.slice(0, BATCH)) {
      const page = await store.writers[x.table].insert(x.table === "categories" ? { name: x.r.name, budget: x.r.budget } : { name: x.r.name });
      await mark(`${x.table}:${x.r.id}`, page.id);
    }
    if (todo.length) return { left: Math.max(0, todo.length - BATCH) + fixed.length + expenses.length + incomes.length || 1 };
  }
  const ref = (table, id) => (id && map.get(`${table}:${id}`)) || null;
  const rows = [
    ...fixed.map((r) => ({ table: "fixed_expenses", r })),
    ...expenses.map((r) => ({ table: "expenses", r })),
    ...incomes.map((r) => ({ table: "incomes", r })),
  ].filter((x) => !map.has(`${x.table}:${x.r.id}`));
  await Promise.all(rows.slice(0, BATCH).map(async ({ table, r }) => {
    const v = { ...r, category_id: ref("categories", r.category_id), payment_method_id: ref("payment_methods", r.payment_method_id) };
    const page = await store.writers[table].insert(v);
    await mark(`${table}:${r.id}`, page.id);
    const paid = table === "fixed_expenses" ? payments.filter((p) => p.fixed_expense_id === r.id).map((p) => p.paid_on).sort().pop() : null;
    if (paid) await store.writers.fixed_expense_payments.insert({ fixed_expense_id: page.id, month: paid, paid_on: paid });
  }));
  return { left: Math.max(0, rows.length - BATCH) };
}
