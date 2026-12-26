// 표의 모양을 한곳에 적어 둔다. 여기서 SQL을 만들고, 앱이 보낸 열 이름이 맞는지도 이걸로 확인한다.
// 열마다 [종류, SQL 조건]. 종류: text·int·real 은 그대로, bool 은 0/1, json 은 글로 저장한다.
const UUID = ["text", "primary key"];
const NOW = ["text", "not null"];
const money = (extra = "") => ["int", extra];
const one = (list) => `check (%c in (${list.map((v) => `'${v}'`).join(", ")}))`;

export const TABLES = {
  // 서버만 읽고 쓰는 표
  app_meta: { key: ["text", "primary key"], value: ["text", ""] },
  sessions: { token_hash: ["text", "primary key"], member_id: ["int", "not null references members (id) on delete cascade"], user_id: ["text", "not null"], created_at: NOW, expires_at: ["text", "not null"] },
  members: { id: ["int", "primary key"], name: ["text", "not null unique"], user_id: ["text", "unique"], created_at: NOW },
  passkeys: {
    id: UUID, member_id: ["int", "not null references members (id) on delete cascade"], user_id: ["text", "not null"],
    credential_id: ["text", "not null unique"], public_key: ["text", "not null"], counter: ["int", "not null default 0"],
    transports: ["json", ""], device_name: ["text", ""], created_at: NOW, last_used_at: ["text", ""],
  },
  invites: { id: UUID, member_id: ["int", "not null references members (id) on delete cascade"], code_hash: ["text", "not null unique"], created_by: ["int", ""], created_at: NOW, expires_at: ["text", "not null"], used_at: ["text", ""] },
  webauthn_challenges: { id: UUID, kind: ["text", "not null"], challenge: ["text", "not null"], invite_id: ["text", ""], created_at: NOW, expires_at: ["text", "not null"] },
  auth_throttle: { key: ["text", "primary key"], count: ["int", "not null default 0"], window_start: ["text", "not null"] },
  shortcut_tokens: {
    id: UUID, member_id: ["int", "not null references members (id) on delete cascade"], user_id: ["text", "not null"], token_hash: ["text", "not null unique"],
    created_at: NOW, last_used_at: ["text", ""], last_seen_at: ["text", ""], last_asked_at: ["text", ""],
  },
  shortcut_log: { id: UUID, member_id: ["int", "not null references members (id) on delete cascade"], reason: ["text", "not null"], shape: ["text", "not null"], created_at: NOW },
  notion_settings: { id: ["int", "primary key"], token: ["text", ""], use_notion: ["bool", "not null default 1"], ok: ["bool", "not null default 0"], page_id: ["text", ""], ds: ["json", ""], props: ["json", ""], updated_at: ["text", ""], updated_by: ["text", ""] },
  notion_status: { id: ["int", "primary key"], ok: ["bool", "not null default 0"], checked_at: ["text", ""], summary: ["json", ""] },
  // 앱에 적었던 기록을 노션으로 옮길 때, 이미 옮긴 줄을 적어 둔다 (두 번 옮기지 않게)
  notion_moved: { key: ["text", "primary key"], page_id: ["text", "not null"] },
  push_keys: { id: ["int", "primary key"], private_jwk: ["json", ""], public_key: ["text", ""], jwt_cache: ["json", ""], created_at: ["text", ""] },
  push_subscriptions: { id: UUID, member_id: ["int", "not null references members (id) on delete cascade"], endpoint: ["text", "not null unique"], created_at: NOW, last_ok_at: ["text", ""] },
  push_asks: { id: UUID, member_id: ["int", "not null references members (id) on delete cascade"], row_key: ["text", "not null"], asked_at: ["text", "not null"], answered_at: ["text", ""], notified_at: ["text", ""], result: ["text", ""] },

  // 가계부 기록
  categories: { id: UUID, name: ["text", "not null unique"], kind: ["text", "not null default '지출' " + one(["지출", "수입"])], budget: money(), memo: ["text", ""], sort: ["int", "not null default 0"], archived: ["bool", "not null default 0"], saving: ["bool", "not null default 0"], created_at: NOW },
  payment_methods: { id: UUID, name: ["text", "not null unique"], needs_transfer: ["bool", "not null default 0"], memo: ["text", ""], sort: ["int", "not null default 0"], archived: ["bool", "not null default 0"], created_at: NOW },
  expenses: {
    id: UUID, kind: ["text", "not null default '변동' " + one(["변동", "고정변동"])], title: ["text", "not null default ''"], amount: money("not null check (amount >= 0)"), spent_on: ["text", "not null"],
    category_id: ["text", "references categories (id) on delete set null"], payment_method_id: ["text", "references payment_methods (id) on delete set null"],
    author: ["text", "not null"], checked: ["bool", "not null default 0"], memo: ["text", ""], source: ["text", "not null default 'app'"], created_at: NOW, updated_at: ["text", ""],
  },
  fixed_expenses: {
    id: UUID, name: ["text", "not null"], amount: money("not null check (amount >= 0)"), pay_day: ["int", "not null default 1 check (pay_day between 1 and 31)"],
    category_id: ["text", "references categories (id) on delete set null"], payment_method_id: ["text", "references payment_methods (id) on delete set null"],
    start_on: ["text", "not null"], end_on: ["text", ""], memo: ["text", ""], created_at: NOW,
  },
  fixed_expense_payments: { id: UUID, fixed_expense_id: ["text", "not null references fixed_expenses (id) on delete cascade"], month: ["text", "not null"], paid_on: ["text", "not null"], paid_by: ["text", "not null"], created_at: NOW },
  incomes: { id: UUID, title: ["text", "not null default ''"], amount: money("not null check (amount >= 0)"), received_on: ["text", "not null"], category_id: ["text", "references categories (id) on delete set null"], author: ["text", "not null"], memo: ["text", ""], created_at: NOW },
  savings_products: { id: UUID, name: ["text", "not null"], kind: ["text", "not null default '적금'"], status: ["text", "not null default '진행중'"], joined_on: ["text", ""], matures_on: ["text", ""], monthly_amount: money(), target_amount: money(), interest_rate: ["real", ""], memo: ["text", ""], created_at: NOW },
  savings_records: { id: UUID, product_id: ["text", "not null references savings_products (id) on delete cascade"], kind: ["text", "not null"], amount: money("not null check (amount >= 0)"), recorded_on: ["text", "not null"], title: ["text", "not null default ''"], author: ["text", "not null"], memo: ["text", ""], created_at: NOW },
  wishlist: { id: UUID, name: ["text", "not null"], price: money(), class: ["text", ""], priority: ["text", ""], status: ["text", "not null default '구매전'"], bought_on: ["text", ""], link: ["text", ""], memo: ["text", ""], created_at: NOW },
  family_events: { id: UUID, name: ["text", "not null"], kind: ["text", ""], side: ["text", ""], event_on: ["text", ""], sent: money(), received: money(), settled: ["bool", "not null default 0"], memo: ["text", ""], created_at: NOW },
  accounts: { id: UUID, name: ["text", "not null"], role: ["text", ""], purpose: ["text", ""], monthly_transfer: money(), transfer_day: ["int", ""], memo: ["text", ""], created_at: NOW },
  month_notes: { month: ["text", "primary key"], memo: ["text", ""], updated_at: ["text", ""] },
};

const INDEXES = [
  "create index if not exists expenses_spent_on on expenses (spent_on)",
  "create index if not exists incomes_received_on on incomes (received_on)",
  "create unique index if not exists payments_once on fixed_expense_payments (fixed_expense_id, month)",
  "create index if not exists savings_records_product on savings_records (product_id)",
  "create index if not exists shortcut_log_member on shortcut_log (member_id, created_at)",
  "create index if not exists push_asks_open on push_asks (asked_at) where answered_at is null and notified_at is null",
];

const SQL_TYPE = { text: "text", int: "integer", real: "real", bool: "integer", json: "text" };
const createTable = (name, cols) =>
  `create table if not exists "${name}" (` +
  Object.entries(cols).map(([c, [type, extra]]) => `"${c}" ${SQL_TYPE[type]} ${extra.replace("%c", `"${c}"`)}`.trim()).join(", ") + ")";

export const SCHEMA_VERSION = "1";
/** 처음 열릴 때 한 번 돌리는 SQL. 여러 번 돌려도 괜찮다. */
export const schemaSql = () => [
  ...Object.entries(TABLES).map(([n, c]) => createTable(n, c)),
  ...INDEXES,
  "insert or ignore into notion_settings (id) values (1)",
  "insert or ignore into notion_status (id) values (1)",
  "insert or ignore into push_keys (id) values (1)",
  `insert into app_meta (key, value) values ('schema', '${SCHEMA_VERSION}') on conflict (key) do update set value = excluded.value`,
];
