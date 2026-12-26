// 처음 설정할 때 넣어 주는 기본 분류와 결제방식. 앱의 더보기에서 언제든 고치고 지울 수 있다.
export const MAX_MEMBERS = 4;

/** 이름 다듬기: 빈칸을 줄이고 괄호 같은 글자는 뺀다 (결제방식 이름 '신용카드(이름)'에 들어가므로) */
export const cleanName = (v) => String(v ?? "").normalize("NFC").replace(/[()<>[\]{}"'`,|\\/]/g, "").replace(/\s+/g, " ").trim().slice(0, 12);

export const COMMON_CATEGORIES = [
  ["식비", "지출"], ["생활비", "지출"], ["주거비", "지출"], ["공과금", "지출"], ["통신비", "지출"], ["보험비", "지출"],
  ["교통비", "지출"], ["의료비", "지출"], ["자기계발", "지출"], ["구독료", "지출"], ["경조사비", "지출"], ["여행", "지출"],
  ["저축", "지출", true], ["기타", "지출"], ["급여", "수입"], ["부수입", "수입"],
];
// 이름에 '신용카드'가 들면 그 사람 카드값으로, '현금'으로 시작하면 쓴 사람에게 돌려줄 돈으로 센다.
// '이체'가 들면 매달 손으로 이체했는지 점검한다.
export const COMMON_METHODS = [["계좌이체", true], ["현금", false]];
export const memberCategories = (name) => [`${name} 용돈`];
export const memberMethods = (name) => [`신용카드(${name})`, `체크카드(${name})`];

const ok = ({ error }) => { if (error) throw new Error("seed: " + error.message); };
const missing = async (db, table, rows) => {
  const { data } = await db.from(table).select("name");
  const have = new Set((data ?? []).map((r) => r.name));
  return rows.filter((r) => !have.has(r.name));
};

export async function seedCommon(db) {
  ok(await db.from("categories").insert(COMMON_CATEGORIES.map(([name, kind, saving], i) => ({ name, kind, saving: !!saving, sort: (i + 1) * 10 }))));
  ok(await db.from("payment_methods").insert(COMMON_METHODS.map(([name, needs_transfer], i) => ({ name, needs_transfer, sort: 200 + i * 10 }))));
}
export async function seedMember(db, name, index) {
  const cats = memberCategories(name).map((n) => ({ name: n, kind: "지출", sort: 25 + index }));
  const methods = memberMethods(name).map((n, i) => ({ name: n, sort: 10 + index * 10 + i }));
  ok(await db.from("categories").insert(await missing(db, "categories", cats)));
  ok(await db.from("payment_methods").insert(await missing(db, "payment_methods", methods)));
}
