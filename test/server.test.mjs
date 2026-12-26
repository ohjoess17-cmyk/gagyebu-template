// 서버 시험: 빈 데이터베이스에서 처음 설정부터 단축어, 노션 연결, 폰 알림까지 실제 Cloudflare 실행기(wrangler dev)로 돌려 본다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fakeNotion } from './fake-notion.mjs';
import { SoftAuthenticator } from './soft-authenticator.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT || 8790);
const ORIGIN = `http://localhost:${PORT}`;
const notion = fakeNotion();
const notionUrl = await notion.listen();
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'gagyebu-'));
const start = async (code) => {
  const child = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--persist-to', state, '--test-scheduled', '--inspector-port', '0', '--var', `NOTION_API:${notionUrl}`, '--var', `SETUP_CODE:${code}`, '--env-file', '/dev/null'], { cwd: ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 120; i++) {
    if (await fetch(ORIGIN + '/api/none').then((r) => r.status === 404, () => false)) return { log: () => log, stop: () => new Promise((r) => { child.on('exit', r); process.kill(-child.pid, 'SIGTERM'); }) };
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server did not start\n' + log);
};
let server = await start('무지개-1234');
const post = async (p, body, token) => {
  const res = await fetch(`${ORIGIN}/api/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { status: res.status, ...(await res.json()) };
};
const pk = (action, body, token) => post('passkey', { action, ...body }, token);
const data = async (token, ...queries) => (await post('data', { queries }, token)).results;
const face = new SoftAuthenticator();
const register = async (code, device_name, who = face) => {
  const o = await pk('register-options', { code });
  assert.equal(o.status, 200, o.message);
  return pk('register-verify', { challenge_id: o.challenge_id, credential: who.create(o.options, ORIGIN), device_name });
};

try {
  // 1. 빈 상태: 처음 설정이 필요하다고 답한다. 설정 전에는 아무것도 읽을 수 없다.
  assert.deepEqual(await pk('state'), { status: 200, setup_needed: true, code_ready: true });
  assert.equal((await post('data', { queries: [{ table: 'expenses' }] })).status, 401);
  assert.equal((await post('notion', { op: 'status' }, 'x')).status, 401);
  assert.equal((await pk('setup', { code: '틀린암호-0000', names: ['하늘'] })).error, 'bad_setup_code');
  assert.equal((await pk('setup', { code: '무지개-1234', names: [' '] })).error, 'no_names');
  assert.equal((await pk('setup', { code: '무지개-1234', names: ['하늘', '하늘이'] })).error, 'same_names', '한 이름이 다른 이름에 들어 있으면 카드 주인을 가릴 수 없다');
  let inv = await pk('setup', { code: '무지개-1234', names: ['하늘'] });
  // 등록을 마치지 않고 다시 해도 된다
  inv = await pk('setup', { code: ' 무지개-1234 ', names: ['하늘', '바다(엄마)'] });
  assert.equal(inv.member_name, '하늘');
  const me = await register(inv.code, '하늘 폰');
  assert.equal(me.status, 200, me.message);
  assert.deepEqual(await pk('state'), { status: 200, setup_needed: false, recovery: false });
  assert.equal((await pk('setup', { code: '무지개-1234', names: ['도둑'] })).error, 'already_set', '설정이 끝나면 설치 암호로 다시 들어올 수 없다');
  assert.equal((await pk('recover', { code: '무지개-1234', name: '하늘' })).error, 'code_used');
  assert.equal((await pk('register-options', { code: inv.code })).error, 'invalid_code', '등록 코드는 한 번만');

  // 2. 로그인, 둘째 사람 등록, 사람 더하기
  const lo = await pk('login-options');
  const t = await pk('login-verify', { challenge_id: lo.challenge_id, credential: face.get(lo.options, ORIGIN) });
  assert.equal(t.member_name, '하늘');
  assert.equal((await pk('login-verify', { challenge_id: lo.challenge_id, credential: face.get(lo.options, ORIGIN) })).error, 'challenge_expired');
  const inv2 = await pk('create-invite', { member_id: 2 }, t.token);
  const other = await register(inv2.code, '바다 폰', new SoftAuthenticator());
  assert.equal(other.member_name, '바다엄마', '괄호는 이름에서 뺀다');
  assert.equal((await pk('add-member', { name: '구름' }, t.token)).member_name, '구름');
  assert.equal((await pk('add-member', { name: '구름' }, t.token)).error, 'same_names');

  // 3. 기본 분류와 기록
  const [members, cats, methods, mine] = await data(t.token, { table: 'members', orders: [['id', true]] }, { table: 'categories', orders: [['sort', true]] }, { table: 'payment_methods', orders: [['sort', true]] }, { table: 'passkeys' });
  assert.deepEqual(members.data.map((m) => m.name), ['하늘', '바다엄마', '구름']);
  assert.ok(['식비', '하늘 용돈', '구름 용돈', '저축'].every((n) => cats.data.some((c) => c.name === n)));
  assert.equal(cats.data.find((c) => c.name === '저축').saving, true);
  assert.ok(methods.data.some((m) => m.name === '신용카드(바다엄마)'));
  assert.deepEqual(mine.data.map((p) => p.device_name), ['하늘 폰'], '패스키는 내 것만 보인다');
  assert.ok(!('public_key' in mine.data[0]));
  const food = cats.data.find((c) => c.name === '식비');
  const card = methods.data.find((m) => m.name === '신용카드(하늘)');
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const ym = today.slice(0, 7);
  const bad = await data(t.token,
    { table: 'expenses', op: 'insert', values: { title: 'x', amount: 1, spent_on: today, author: '모르는 사람' } },
    { table: 'sessions' }, { table: 'notion_settings' }, { table: 'members', op: 'delete', filters: [['eq', 'id', 1]] },
    { table: 'expenses', op: 'delete' }, { table: 'expenses', op: 'update', values: { 'title" = 1; --': 1 }, filters: [['eq', 'id', 'a']] },
    { table: 'categories', op: 'insert', values: { name: '식비' } });
  assert.ok(bad.every((r) => r.error), '막아야 하는 요청들');
  assert.equal(bad[6].error.message, '같은 이름이 이미 있어요.');
  await data(t.token,
    { table: 'expenses', op: 'insert', values: { kind: '변동', title: '점심', amount: 9000, spent_on: today, category_id: food.id, payment_method_id: card.id, author: '하늘' } },
    { table: 'incomes', op: 'insert', values: { title: '월급', amount: 2000000, received_on: today, author: '하늘' } },
    { table: 'fixed_expenses', op: 'insert', values: { name: '월세', amount: 500000, pay_day: 25, start_on: `${ym}-01` } },
    { table: 'month_notes', op: 'upsert', values: { month: `${ym}-01`, memo: '첫 달' } },
    { table: 'month_notes', op: 'upsert', values: { month: `${ym}-01`, memo: '고친 메모' } });
  const [ex, fx, note] = await data(t.token, { table: 'expenses' }, { table: 'fixed_expenses' }, { table: 'month_notes' });
  assert.equal(ex.data[0].amount, 9000);
  assert.equal(ex.data[0].checked, false);
  assert.deepEqual(note.data.map((n) => n.memo), ['고친 메모']);
  await data(t.token, { table: 'fixed_expense_payments', op: 'insert', values: { fixed_expense_id: fx.data[0].id, month: `${ym}-01`, paid_on: today, paid_by: '하늘' } });

  // 4. 단축어: 먼저 적고, 고른 분류를 붙이고, 같은 알림은 한 번만
  const key = (await pk('create-shortcut-token', {}, t.token)).token;
  assert.equal((await post('record', { token: 'gk_WRONG', text: '하늘카페 1,000원 승인' })).status, 401);
  const text = '[Web발신]\n신한카드(1234)승인 홍*동 12,300원(일시불) 하늘카페';
  const r1 = await post('record', { token: key, text, ask: true });
  assert.equal(r1.recorded, true, JSON.stringify(r1));
  assert.ok(r1.choices.includes('식비') && r1.choices.includes('무시'));
  const r2 = await post('record', { token: key, text, category: '식비' });
  assert.equal(r2.updated, true, JSON.stringify(r2));
  assert.equal((await post('record', { token: key, text, ask: true })).reason, 'duplicate');
  assert.equal((await post('record', { token: key, text: '입금 50,000원 박영희', ask: true })).as, 'income');
  const r3 = await post('record', { token: key, text: '3,000원 승인 편의점', ask: true });
  assert.equal(r3.recorded, true);
  assert.equal((await post('record', { token: key, text: '3,000원 승인 편의점', category: '무시' })).removed, true);
  const [after] = await data(t.token, { table: 'expenses', filters: [['eq', 'source', 'shortcut']] });
  assert.deepEqual(after.data.map((e) => [e.title, e.amount, e.category_id, e.payment_method_id, e.author]), [['하늘카페', 12300, food.id, card.id, '하늘']]);

  // 5. 폰 알림: 서명 열쇠를 스스로 만들고, 켠 폰이 있을 때만 물은 기록을 남긴다
  const pushKey = await post('push', { op: 'key' }, t.token);
  assert.equal(Buffer.from(pushKey.key, 'base64url').length, 65);
  assert.equal((await post('push', { op: 'subscribe', endpoint: 'https://evil.example.com/x' }, t.token)).error, 'bad_endpoint');
  assert.equal((await post('push', { op: 'status' }, t.token)).devices, 0);
  assert.equal((await fetch(`${ORIGIN}/__scheduled?cron=*+*+*+*+*`)).status, 200);

  // 6. 노션 연결: 틀린 토큰, 페이지 없음, 표 만들기, 기록 옮기기, 점검
  const connect = (body) => post('notion', { op: 'set_token', token: notion.token, ...body }, t.token);
  assert.equal((await connect({ token: 'ntn_WRONG_WRONG_WRONG_WRONG' })).error, 'bad_token');
  assert.equal((await connect()).error, 'notion_no_page');
  const home = notion.addPage('우리집 가계부');
  notion.addPage('하위 페이지', { type: 'page_id', page_id: home.id });
  // 표를 만들다가 끊겨도, 검색에 늦게 나와도, 다시 하면 두 벌이 생기지 않는다
  notion.hideNew(true);
  notion.fail.push(0, 0, 0, 0, 0, 500);
  assert.equal((await connect()).status, 400);
  const c1 = await connect();
  assert.equal(c1.connected, true, c1.message);
  assert.equal(c1.ready, false, '옮기기와 점검이 끝나야 노션을 쓴다');
  notion.hideNew(false);
  assert.deepEqual([...notion.sources.values()].map((s) => s.title[0].plain_text).sort(), ['결제방식', '고정지출(고정금액)', '고정지출(변동금액)', '변동지출', '수입', '카테고리']);
  let left = 1; let rounds = 0; let most = 0;
  while (left > 0) {
    const before = notion.calls.length;
    const m = await post('notion', { op: 'move' }, t.token);
    assert.equal(m.status, 200, m.message);
    left = m.left; rounds++; most = Math.max(most, notion.calls.length - before);
    assert.ok(rounds < 20);
  }
  assert.ok(most <= 45, `요청 하나에 바깥 연결 ${most}번 (무료 요금제는 50번까지)`);
  const chk = await post('notion', { op: 'check' }, t.token);
  assert.equal(chk.ready, true, chk.message);
  assert.deepEqual(notion.rows('변동지출').map((r) => [r['내용'], r['지출액'], r['카테고리'], r['결제방식'], r['작성자']]).sort(), [['점심', 9000, '식비', '신용카드(하늘)', '하늘'], ['하늘카페', 12300, '식비', '신용카드(하늘)', '하늘']].sort());
  assert.equal(notion.rows('고정지출(고정금액)')[0]['결제일'], today);
  assert.equal(notion.rows('수입').length, 2);
  assert.ok(!notion.rows('카테고리').some((r) => r['이름'] === '급여'), '수입 분류는 옮기지 않는다');
  assert.equal(notion.rows('카테고리')[0]['이름'], '식비', '순서대로');

  // 7. 노션을 쓰는 동안: 앱과 단축어가 노션에 적고 읽는다
  const nq = async (...queries) => (await post('notion', { op: 'batch', queries }, t.token)).results;
  const r4 = await post('record', { token: key, text: '7,000원 승인 바다서점', ask: true });
  assert.equal(r4.recorded, true, JSON.stringify(r4));
  await post('record', { token: key, text: '7,000원 승인 바다서점', category: '자기계발' });
  assert.equal(notion.rows('변동지출').find((r) => r['내용'] === '바다서점')['카테고리'], '자기계발');
  const [ne, nc] = await nq({ table: 'expenses', op: 'select', filters: [['gte', 'spent_on', `${ym}-01`], ['lte', 'spent_on', `${ym}-31`]] }, { table: 'categories', op: 'select' });
  assert.equal(ne.data.length, 3);
  const saving = nc.data.find((c) => c.saving);
  const [only] = await nq({ table: 'expenses', op: 'select', filters: [['in', 'category_id', [saving.id]], ['gte', 'spent_on', `${ym}-01`]] });
  assert.equal(only.data.length, 0);
  assert.equal((await post('notion', { op: 'status' }, t.token)).counts.variable, 2);
  // 토큰은 어떤 답에도 나오지 않는다
  assert.ok(!JSON.stringify(await post('notion', { op: 'status' }, t.token)).includes(notion.token));

  // 8. 다시 연결하면 이미 있는 표를 그대로 쓴다. 끊으면 앱의 기록으로 돌아간다.
  await post('notion', { op: 'disconnect' }, t.token);
  assert.equal((await post('notion', { op: 'status' }, t.token)).connected, false);
  const again = await connect();
  assert.equal(again.made, 0, again.message);
  while ((await post('notion', { op: 'move' }, t.token)).left > 0);
  assert.equal(notion.rows('변동지출').length, 3, '두 번 옮기지 않는다');
  assert.equal((await post('notion', { op: 'check' }, t.token)).ready, true);

  // 9. 폰을 잃어버림: 설치 암호를 새로 바꾸면 한 번 다시 등록할 수 있다
  await server.stop();
  server = await start('새암호-5678901');
  assert.deepEqual(await pk('state'), { status: 200, setup_needed: false, recovery: true });
  assert.equal((await pk('recover', { code: '새암호-5678901', name: '없는이' })).error, 'no_member');
  const rec = await pk('recover', { code: '새암호-5678901', name: '하늘' });
  const back = await register(rec.code, '새 폰', new SoftAuthenticator());
  assert.equal(back.member_name, '하늘');
  assert.equal((await pk('state')).recovery, false);
  assert.equal((await data(back.token, { table: 'expenses' }))[0].data.length, 2, '기록이 그대로 있다');
  // 설치 암호를 계속 틀리면 막힌다
  for (let i = 0; i < 10; i++) await pk('recover', { code: 'wrong-wrong', name: '하늘' });
  assert.equal((await pk('recover', { code: 'wrong-wrong', name: '하늘' })).status, 429);
  // 로그아웃한 표는 못 쓴다
  await pk('logout', {}, back.token);
  assert.equal((await post('data', { queries: [] }, back.token)).status, 401);
  // 설치 암호가 없으면 설정할 수 없다고 알려 준다
  await server.stop();
  server = await start('');
  assert.equal((await pk('recover', { code: '', name: '하늘' })).error, 'no_setup_code');
  console.log(`server OK (노션 옮기기 ${rounds}번, 한 번에 최대 ${most}번 연결)`);
} catch (e) {
  console.error(server.log().split('\n').filter((l) => /error|Error|data:|db error/.test(l)).slice(-15).join('\n'));
  throw e;
} finally {
  await server.stop();
  await notion.close();
  fs.rmSync(state, { recursive: true, force: true });
}
