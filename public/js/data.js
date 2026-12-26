/* 데이터 길잡이. 노션이 연결돼 있으면 지출·수입·고정지출·카테고리·결제방식을 노션에서 읽고 쓰고, 아니면 우리 집 서버의
   데이터베이스에서 읽고 쓴다. 노션에는 서버를 거쳐서만 닿는다 (노션 토큰은 앱에 없다). */
(function () {
  'use strict';
  if (window.GagyebuData) return;
  const A = window.Auth;
  const K = window.GagyebuClient;
  // 노션에 있는 표와, 그 표에서 노션에 칸이 있는 값들
  const FIELDS = {
    expenses: ['amount', 'title', 'spent_on', 'category_id', 'payment_method_id', 'author', 'checked'],
    incomes: ['amount', 'title', 'received_on'],
    fixed_expenses: ['name', 'amount', 'pay_day', 'category_id', 'payment_method_id', 'start_on'],
    fixed_expense_payments: [],
    categories: ['name', 'budget'],
    payment_methods: ['name'],
  };
  const D = { notion: false, status: null };

  const call = (body) => K.call('notion', body);
  const enqueue = K.batcher((queries) => call({ op: 'batch', queries }));
  // 지출은 줄이 많아서 따로 부른다. 무료 요금제는 요청 하나가 쓸 수 있는 계산 시간이 짧다.
  const enqueueExpenses = K.batcher((queries) => call({ op: 'batch', queries }));

  D.db = {
    get auth() { return A.client.auth; },
    from(table) { return D.notion && FIELDS[table] ? new K.Query(table, table === 'expenses' ? enqueueExpenses : enqueue) : A.client.from(table); },
  };
  /** 로그인 직후 한 번: 노션이 연결돼 있는지 서버에 묻는다 */
  D.init = async function () {
    const s = await call({ op: 'status' });
    D.status = s;
    D.notion = !!s.ready;
    return s;
  };
  /** 노션을 쓸 때는 노션에 칸이 없는 입력란을 보여 주지 않는다 */
  D.fields = function (table, fields, row) {
    if (!D.notion || !FIELDS[table]) return fields;
    const fixedVar = table === 'expenses' && row && row.kind === '고정변동';
    return fields.filter((f) => FIELDS[table].includes(f.key) && !(fixedVar && f.key === 'checked'));
  };
  D.usesNotion = (table) => D.notion && !!FIELDS[table];
  /**
   * 노션을 연결한다: 토큰을 서버에 맡기면 서버가 노션 페이지에 표를 만들고, 앱에 적어 둔 기록을 옮긴 뒤 점검한다.
   * onStep 은 지금 무엇을 하는지 화면에 알려 줄 때 부른다.
   */
  D.connect = async function (token, page, onStep) {
    onStep('노션에 표를 만드는 중…');
    D.status = await call({ op: 'set_token', token, page });
    return D.finish(onStep);
  };
  /** 옮기기와 점검. 중간에 끊겼으면 여기부터 다시 하면 된다. */
  D.finish = async function (onStep) {
    onStep('기록을 노션으로 옮기는 중…');
    for (let left = 1, n = 0; left > 0 && n < 500; n++) {
      ({ left } = await call({ op: 'move' }));
      if (left > 0) onStep(`기록을 노션으로 옮기는 중… ${left}줄 남음`);
    }
    onStep('마지막으로 점검하는 중…');
    return D.recheck();
  };
  D.recheck = async function () { const s = await call({ op: 'check' }); D.status = s; D.notion = !!s.ready; return s; };
  D.disconnect = async function () { const s = await call({ op: 'disconnect' }); D.status = s; D.notion = false; return s; };
  window.GagyebuData = D;
})();
