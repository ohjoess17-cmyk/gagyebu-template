import assert from 'node:assert/strict';
import fs from 'node:fs';
// 화면 코드는 브라우저용이라 글로 읽어 와서 돌린다
const box = {};
new Function('self', fs.readFileSync(new URL('../public/js/calc.js', import.meta.url), 'utf8')).call(box, box);
const C = box.Calc;

assert.equal(C.daysInMonth('2027-02'), 28);
assert.equal(C.daysInMonth('2028-02'), 29);
assert.equal(C.addMonths('2026-12', 1), '2027-01');
assert.equal(C.addMonths('2026-01', -1), '2025-12');
assert.equal(C.dayDiff('2026-12-11', '2026-12-31'), 20);

const cats = [
  { id: 'c1', name: '식비', kind: '지출', budget: 500000 },
  { id: 'c2', name: '주거비', kind: '지출', budget: 800000 },
  { id: 'c3', name: '구독료', kind: '지출', budget: null },
  { id: 'c9', name: '급여', kind: '수입', budget: null },
];
const methods = [
  { id: 'm1', name: '신용카드(하늘)', needs_transfer: false },
  { id: 'm2', name: '계좌이체', needs_transfer: true },
];
const d = {
  categories: cats, methods,
  expenses: [
    { kind: '변동', amount: 12000, spent_on: '2026-12-03', category_id: 'c1', payment_method_id: 'm1', author: '하늘' },
    { kind: '변동', amount: 8000, spent_on: '2026-12-05', category_id: 'c1', payment_method_id: 'm1', author: '바다' },
    { kind: '고정변동', amount: 54300, spent_on: '2026-12-10', category_id: 'c2', payment_method_id: 'm2', author: '하늘' },
    { kind: '변동', amount: 30000, spent_on: '2026-11-20', category_id: 'c1', payment_method_id: 'm1', author: '하늘' },
  ],
  incomes: [
    { amount: 3000000, received_on: '2026-12-10' },
    { amount: 2500000, received_on: '2026-11-10' },
  ],
  fixedExpenses: [
    { id: 'f1', name: '월세', amount: 700000, pay_day: 31, category_id: 'c2', payment_method_id: 'm2', start_on: '2026-01-01', end_on: null },
    { id: 'f2', name: '영상구독', amount: 17000, pay_day: 5, category_id: 'c3', payment_method_id: 'm1', start_on: '2026-01-01', end_on: null },
    { id: 'f3', name: '끝난 구독', amount: 9900, pay_day: 1, category_id: 'c3', payment_method_id: 'm1', start_on: '2025-01-01', end_on: '2026-11-30' },
    { id: 'f4', name: '내년 시작', amount: 50000, pay_day: 15, category_id: 'c3', payment_method_id: 'm2', start_on: '2027-01-01', end_on: null },
    { id: 'f5', name: '관리비 이체', amount: 100000, pay_day: 10, category_id: 'c2', payment_method_id: 'm2', start_on: '2026-01-01', end_on: null },
  ],
  payments: [],
  products: [
    { id: 'p1', name: '적금', status: '진행중', monthly_amount: 300000, target_amount: 3600000, matures_on: '2027-06-30' },
    { id: 'p2', name: '끝난 예금', status: '만기', monthly_amount: null, target_amount: null, matures_on: '2026-10-01' },
    { id: 'p3', name: '지난 적금', status: '진행중', monthly_amount: 100000, target_amount: null, matures_on: '2026-11-30' },
    { id: 'p4', name: '중단 무기록', status: '중단' },
  ],
  savingsRecords: [
    { product_id: 'p1', kind: '납입', amount: 300000, recorded_on: '2026-10-25' },
    { product_id: 'p1', kind: '납입', amount: 300000, recorded_on: '2026-11-25' },
    { product_id: 'p1', kind: '납입', amount: 300000, recorded_on: '2026-12-01' },
    { product_id: 'p1', kind: '이자', amount: 5000, recorded_on: '2026-12-01' },
    { product_id: 'p1', kind: '일부출금', amount: 50000, recorded_on: '2026-12-02' },
    { product_id: 'p2', kind: '납입', amount: 1000000, recorded_on: '2025-10-01' },
    { product_id: 'p2', kind: '만기수령', amount: 1035000, recorded_on: '2026-10-01' },
  ],
};
const today = '2026-12-11';

// 월별 결산
const s = C.monthSummary(d, '2026-12', today);
assert.equal(s.income, 3000000);
assert.equal(s.variable, 20000);
assert.equal(s.fixedVariable, 54300);
assert.equal(s.fixedFixed, 817000);            // 월세 + 영상구독 + 관리비 (끝난 것·내년 것 제외)
assert.equal(s.totalExpense, 891300);
assert.equal(s.savingsPaid, 300000);
assert.equal(s.remaining, 3000000 - 891300 - 300000);
assert.equal(s.savingsRate, 0.1);
assert.equal(s.budgetTotal, 1300000);
assert.deepEqual(s.byAuthor, { 하늘: 12000, 바다: 8000 });
assert.equal(s.savingsTotal, 855000);          // p1 900000+5000-50000, p3 0 / 만기·중단 제외
const nov = C.monthSummary(d, '2026-11', today);
assert.equal(nov.fixedFixed, 826900);          // 11월엔 끝난 구독이 아직 살아 있음
assert.equal(nov.savingsRate, 300000 / 2500000);

// 저축상품
const p1 = C.productStats(d.products[0], d.savingsRecords, today);
assert.equal(p1.balance, 855000);
assert.equal(p1.monthStatus, 'done');
assert.equal(p1.monthsLeft, 6);
assert.equal(p1.monthlyNeeded, Math.ceil((3600000 - 855000) / 6));
assert.equal(p1.finalProfit, null);
assert.deepEqual(p1.warnings, []);
const p2 = C.productStats(d.products[1], d.savingsRecords, today);
assert.equal(p2.balance, 0);
assert.equal(p2.finalProfit, 35000);
assert.deepEqual(p2.warnings, []);
const p3 = C.productStats(d.products[2], d.savingsRecords, today);
assert.equal(p3.monthStatus, 'todo');
assert.equal(p3.warnings.length, 1);
assert.match(C.productStats(d.products[3], d.savingsRecords, today).warnings[0], /수령 기록이 없어요/);

// 카테고리·결제방식
const cs = Object.fromEntries(C.categoryStats(d, '2026-12').map((c) => [c.name, c]));
assert.equal(cs['식비'].spent, 20000);
assert.equal(cs['식비'].last, 30000);
assert.equal(cs['식비'].left, 480000);
assert.equal(cs['식비'].usage, 0.04);
assert.equal(cs['주거비'].spent, 54300 + 700000 + 100000);
assert.equal(cs['구독료'].spent, 17000);
assert.equal(cs['구독료'].last, 26900);
assert.equal(cs['구독료'].usage, null);
assert.ok(!cs['급여']);
const ms = Object.fromEntries(C.methodStats(d, '2026-12').map((m) => [m.name, m]));
assert.equal(ms['신용카드(하늘)'].spent, 20000 + 17000);
assert.equal(ms['계좌이체'].spent, 54300 + 700000 + 100000);

// 월말 이체 점검
let t = C.transferList(d, '2026-12', today);
assert.equal(t.items.length, 3);
assert.deepEqual(t.manual.map((i) => i.fx.name), ['관리비 이체', '월세']);
assert.equal(t.pending.length, 2);
assert.equal(t.pendingAmount, 800000);
assert.equal(t.overdue, 1);
const byName = (n) => t.items.find((i) => i.fx.name === n).status;
assert.equal(byName('관리비 이체').label, '🔴 이체 안 함 (1일 지남)');
assert.equal(byName('월세').label, '20일 뒤 직접 이체');
assert.equal(byName('월세').due, '2026-12-31');
assert.equal(byName('영상구독').label, '결제됨');
// 이체 기록을 남기면 완료로 바뀜
d.payments.push({ fixed_expense_id: 'f5', month: '2026-12-01', paid_on: '2026-12-11', paid_by: '하늘' });
t = C.transferList(d, '2026-12', today);
assert.equal(byName('관리비 이체').label, '✅ 이번 달 이체함');
assert.equal(t.pending.length, 1);
assert.equal(t.overdue, 0);
// 지난달 기록은 이번 달에 영향 없음, 31일 결제는 2월에 말일로
assert.equal(C.transferList(d, '2027-02', '2027-02-28').items.find((i) => i.fx.name === '월세').status.label, '🟠 오늘 직접 이체');
assert.equal(C.transferList(d, '2027-01', '2027-01-10').items.length, 4);
assert.equal(C.transferStatus(d.fixedExpenses[1], methods[0], null, '2026-12', '2026-12-01').label, '4일 뒤 결제');

assert.equal(C.won(1234567), '1,234,567원');
assert.equal(C.pct(0.256), '26%');


// 저축으로 세는 분류와 달마다 저축
{
  const d2 = {
    categories: [{ id: 'a', name: '식비', kind: '지출' }, { id: 'b', name: '저축', kind: '지출', saving: true }, { id: 'c', name: '예비저축', kind: '지출', saving: true }],
    methods, fixedExpenses: [{ id: 'x', name: '정기적금', amount: 200000, pay_day: 10, category_id: 'b', payment_method_id: 'm2', start_on: '2026-11-01', end_on: null }],
    expenses: [
      { id: '1', kind: '변동', title: '비상금', amount: 50000, spent_on: '2026-12-02', category_id: 'c', author: '하늘' },
      { id: '2', kind: '변동', title: '저녁', amount: 20000, spent_on: '2026-12-02', category_id: 'a', author: '바다' },
    ],
    incomes: [{ amount: 1000000, received_on: '2026-12-01' }], payments: [], products: [], savingsRecords: [],
  };
  const m = C.monthSummary(d2, '2026-12', today);
  assert.equal(m.totalExpense, 20000, '저축 분류는 지출로 세지 않는다');
  assert.equal(m.totalExpense + m.savingTotal + m.remaining, m.income);
  const dec = C.savingMonthFromLedger(d2, '2026-12');
  assert.deepEqual([dec.total, dec.asideTotal], [200000, 50000]);
  const h = C.savingsHistory([], ['2026-11', '2026-12'].map((ym) => C.savingMonthFromLedger(d2, ym)));
  assert.deepEqual(h.months.map((x) => [x.ym, x.total, x.running]), [['2026-12', 200000, 400000], ['2026-11', 200000, 200000]]);
  const daily = C.dailySpend(d2, '2026-12');
  assert.deepEqual(daily.byDay['2026-12-02'], { amount: 20000, count: 1 });
}

// 공용통장에서 보낼 돈: 신용카드(주인별)와 현금(적은 사람별)
{
  const r = C.reimburse({
    members: [{ name: '하늘' }, { name: '바다' }],
    methods: [{ id: 'k', name: '신용카드(하늘)' }, { id: 'c', name: '현금' }, { id: 'x', name: '신용카드(회사)' }, { id: 'b', name: '계좌이체' }],
    expenses: [
      { amount: 1000, spent_on: '2026-12-01', payment_method_id: 'k', author: '바다' },
      { amount: 300, spent_on: '2026-12-01', payment_method_id: 'c', author: '바다' },
      { amount: 70, spent_on: '2026-12-01', payment_method_id: 'x', author: '하늘' },
      { amount: 5, spent_on: '2026-12-01', payment_method_id: null, author: '하늘' },
    ],
    fixedExpenses: [],
  }, '2026-12');
  assert.deepEqual(r.rows.map((x) => [x.name, x.total]), [['하늘', 1000], ['바다', 300], ['신용카드(회사)', 70]]);
  assert.equal(r.noMethod, 1);
}

// 카드 앱 캡처 글을 기록과 맞추기
{
  const items = C.parseCapture('12월 이용금액 99,000원\n12.19 (토)\n하늘카페 5,000원\n17:16ㆍ일시불\n바다서점 -7,000원\n취소', { ym: '2026-12' });
  assert.deepEqual(items.map((i) => [i.date, i.amount, i.text, i.cancel]), [['2026-12-19', 5000, '하늘카페', false], ['2026-12-19', 7000, '바다서점', true]]);
  const res = C.matchCapture(items, [{ id: 'a', kind: '변동', amount: 5000, spent_on: '2026-12-18', checked: false }], { ym: '2026-12' });
  assert.deepEqual(res.matched.map((m) => m.expense.id), ['a']);
}

// 단축어 만들기 글
{
  const g = C.shortcutGuide({ url: 'https://example.com/api/record', token: 'gk_ABC' });
  assert.equal(g.split('\n').length, 7);
  assert.ok(g.includes('https://example.com/api/record') && g.includes('token(gk_ABC)') && g.includes('ask(참)'));
  assert.equal(C.shortcutGuide({ url: 'https://example.com', token: '' }), '');
}
console.log('calc OK');
