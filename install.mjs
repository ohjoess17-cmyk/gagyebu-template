// 우리 집 가계부를 내 Cloudflare 계정에 설치한다. 폴더 안에서: node install.mjs
// 몇 번을 다시 돌려도 괜찮다. 이미 설치돼 있으면 새 판으로 고치기만 하고, 기록과 설치 암호는 그대로 둔다.
//
//   node install.mjs                     설치하거나 새 판으로 고치기
//   node install.mjs --account 계정ID      Cloudflare 계정이 여러 개일 때 고르기
//   node install.mjs --address 이름        주소의 가운데 글자 정하기 (gagyebu.이름.workers.dev, 새 계정에서만)
//   node install.mjs --new-code           폰을 모두 잃어버렸을 때 설치 암호를 새로 만들기
//   node install.mjs --logout             이 컴퓨터에서 Cloudflare 로그아웃
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const NAME = 'gagyebu';
const API = process.env.CLOUDFLARE_API_BASE_URL || 'https://api.cloudflare.com/client/v4';
// 설치에 꼭 필요한 권한만 달라고 한다 (기본값은 결제, 메일까지 포함해 너무 넓다)
const SCOPES = ['account:read', 'user:read', 'workers:write', 'workers_scripts:write', 'd1:write'];
const at = (f) => path.join(ROOT, f);
const say = (s = '') => console.log(s);
class Stop extends Error {}
const stop = (...lines) => { throw new Stop(lines.join('\n')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const value = (n) => { const i = args.indexOf(n); return i < 0 ? null : args[i + 1] || stop(`${n} 뒤에 값을 적어 주세요.`); };

const env = { ...process.env, WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false', FORCE_COLOR: '0' };
const run = (cmd, argv, { show = false, shell = false } = {}) => new Promise((resolve) => {
  const child = spawn(cmd, argv, { cwd: ROOT, env, shell, stdio: ['ignore', show ? 'inherit' : 'pipe', show ? 'inherit' : 'pipe'] });
  let out = '', err = '';
  child.stdout?.on('data', (d) => { out += d; });
  child.stderr?.on('data', (d) => { err += d; });
  child.on('error', (e) => resolve({ code: 1, out, err: String(e.message) }));
  child.on('close', (code) => resolve({ code, out, err }));
});
const wrangler = (argv, opt) => run(process.execPath, [at('node_modules/wrangler/bin/wrangler.js'), ...argv], opt);
const jsonIn = (s) => { try { return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)); } catch { return null; } };

// ── Cloudflare에 묻기 ──
let auth = null;
const cf = async (method, p, body) => {
  let res, j;
  try {
    res = await fetch(API + p, { method, headers: { ...auth, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    j = await res.json();
  } catch (e) { stop('Cloudflare에 연결하지 못했어요. 인터넷을 확인하고 다시 해 주세요.', `(${e.message})`); }
  return { ok: res.ok && j.success !== false, status: res.status, result: j.result, code: j.errors?.[0]?.code, message: j.errors?.[0]?.message || `HTTP ${res.status}` };
};
const need = (r, what) => (r.ok ? r.result : stop(`${what}에서 막혔어요.`, `Cloudflare의 답: ${r.message}`));

const main = async () => {
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj < 22 || (maj === 22 && min < 19)) stop(`Node.js가 오래됐어요 (지금 ${process.versions.node}). https://nodejs.org 에서 LTS 판을 새로 설치해 주세요. 22.19 이상이면 돼요.`);

  say('1/6 설치에 쓰는 도구 준비');
  const wanted = JSON.parse(fs.readFileSync(at('package.json'), 'utf8')).devDependencies.wrangler;
  const have = (() => { try { return JSON.parse(fs.readFileSync(at('node_modules/wrangler/package.json'), 'utf8')).version; } catch { return null; } })();
  if (have !== wanted || !fs.existsSync(at('node_modules/qrcode-generator')) || !fs.existsSync(at('node_modules/@simplewebauthn/server'))) {
    const r = await run('npm', ['ci', '--no-fund', '--no-audit'], { shell: process.platform === 'win32' });
    if (r.code) stop('도구를 내려받지 못했어요. 인터넷을 확인하고 다시 해 주세요.', r.err.trim().split('\n').slice(-8).join('\n'));
  }

  if (flag('--logout')) {
    await wrangler(['logout']);
    if (jsonIn((await wrangler(['whoami', '--json'])).out)?.loggedIn) stop('로그아웃이 되지 않았어요. 인터넷을 확인하고 다시 해 주세요.');
    say('이 컴퓨터에서 Cloudflare 로그아웃을 했어요. 가계부는 그대로 돌아가요.');
    return;
  }

  say('2/6 Cloudflare 로그인 확인');
  let me = jsonIn((await wrangler(['whoami', '--json'])).out);
  if (!me?.loggedIn) {
    say('    → 브라우저가 열려요. 내 Cloudflare 계정으로 로그인하고 허용(Authorize)을 눌러 주세요.');
    say('    → 창이 안 열리면 아래에 나오는 주소를 브라우저에 붙여 넣어 주세요.');
    const r = await wrangler(['login', '--scopes', ...SCOPES], { show: true });
    me = r.code ? null : jsonIn((await wrangler(['whoami', '--json'])).out);
    if (!me?.loggedIn) stop('로그인이 끝나지 않았어요. 브라우저에서 허용을 누를 준비가 되면 이 명령을 다시 돌려 주세요.');
  }
  const wantedAccount = value('--account') || process.env.CLOUDFLARE_ACCOUNT_ID;
  const accounts = me.accounts || [];
  const account = wantedAccount ? accounts.find((a) => a.id === wantedAccount) : accounts.length === 1 ? accounts[0] : null;
  if (!account) {
    stop(accounts.length ? (wantedAccount ? '그 계정ID를 찾지 못했어요. 아래에서 골라 주세요.' : 'Cloudflare 계정이 여러 개예요. 어디에 설치할지 골라서 다시 돌려 주세요.') : '이 로그인으로 쓸 수 있는 Cloudflare 계정이 없어요.',
      ...accounts.map((a) => `  node install.mjs --account ${a.id}   (${a.name})`));
  }
  env.CLOUDFLARE_ACCOUNT_ID = account.id;
  say(`    설치할 계정: ${account.name}`);
  const t = jsonIn((await wrangler(['auth', 'token', '--json'])).out);
  if (t?.token) auth = { Authorization: `Bearer ${t.token}` };
  else if (t?.key && t?.email) auth = { 'X-Auth-Key': t.key, 'X-Auth-Email': t.email };
  else stop('로그인 정보를 읽지 못했어요. node install.mjs --logout 을 한 뒤 다시 해 주세요.');
  const acc = `/accounts/${account.id}`;

  // 이미 설치돼 있는지. 같은 이름의 다른 앱이면 건드리지 않는다.
  const set = await cf('GET', `${acc}/workers/scripts/${NAME}/settings`);
  const installed = set.ok;
  if (!set.ok && set.status !== 404) need(set, '이미 설치된 것이 있는지 보기');
  const bound = (set.result?.bindings || []).find((b) => b.name === 'DB' && b.type === 'd1');
  if (installed && !bound) stop(`이 계정에 이름이 "${NAME}"인 다른 앱이 이미 있어요. 덮어쓰면 그 앱이 사라지니 멈췄어요.`, 'Cloudflare에서 그 앱을 확인한 뒤 어떻게 할지 정해 주세요.');
  const hasCode = (set.result?.bindings || []).some((b) => b.name === 'SETUP_CODE');

  if (flag('--new-code') && !installed) stop('이 계정에는 아직 가계부가 없어요. 먼저 node install.mjs 로 설치해 주세요.');

  say('3/6 주소 정하기');
  let sub = await cf('GET', `${acc}/workers/subdomain`);
  if (!sub.ok && sub.code !== 10007 && sub.status !== 404) need(sub, '주소 보기');
  let word = sub.result?.subdomain;
  const asked = value('--address');
  if (word && asked && asked !== word) say(`    이 계정은 이미 "${word}" 주소를 쓰고 있어서 그대로 써요.`);
  if (!word) {
    if (asked && !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(asked)) stop('주소에는 영어 소문자, 숫자, 가운데 줄(-)만 쓸 수 있어요.');
    for (let i = 0; i < 5 && !word; i++) {
      const tryName = asked || 'home-' + crypto.randomBytes(4).toString('hex');
      const r = await cf('PUT', `${acc}/workers/subdomain`, { subdomain: tryName });
      if (r.ok) word = r.result?.subdomain || tryName;
      else if (asked || r.code !== 10031) {
        stop(r.code === 10031 ? `"${asked}"는 이미 다른 사람이 쓰는 주소예요. 다른 이름으로 해 주세요.` : '주소를 만들지 못했어요.', `Cloudflare의 답: ${r.message}`,
          'Cloudflare에 막 가입했다면, 메일로 온 이메일 확인을 마쳤는지 먼저 봐 주세요.');
      }
    }
    if (!word) stop('주소를 만들지 못했어요. 잠시 뒤 다시 해 주세요.');
  }
  const origin = `https://${NAME}.${word}.workers.dev`;
  say(`    우리 집 가계부 주소: ${origin}`);

  say('4/6 데이터베이스 준비');
  let dbId = bound?.id || bound?.database_id;
  if (!dbId) {
    const list = need(await cf('GET', `${acc}/d1/database?name=${NAME}&per_page=100`), '데이터베이스 찾기');
    const same = list.find((d) => d.name === NAME);
    if (same) {
      // 앞서 하다 만 설치거나, 앱만 지우고 기록은 남겨 둔 경우다. 우리 표가 아니면 쓰지 않는다.
      const q = need(await cf('POST', `${acc}/d1/database/${same.uuid}/query`, { sql: "select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not like '\\_cf\\_%' escape '\\'" }), '데이터베이스 살펴보기');
      const tables = (q?.[0]?.results || []).map((r) => r.name);
      if (tables.length && !(tables.includes('app_meta') && tables.includes('passkeys'))) stop(`이 계정에 이름이 "${NAME}"인 다른 데이터베이스가 이미 있어서 멈췄어요.`);
      dbId = same.uuid;
      say(tables.length ? '    전에 쓰던 가계부 기록을 찾아서 이어 써요.' : '    앞서 만든 데이터베이스를 이어 써요.');
    } else dbId = need(await cf('POST', `${acc}/d1/database`, { name: NAME }), '데이터베이스 만들기').uuid;
  }
  if (!/^[0-9a-f-]{36}$/i.test(dbId || '')) stop('데이터베이스 번호를 읽지 못했어요. 다시 해 주세요.');

  say('5/6 가계부 올리기');
  const base = fs.readFileSync(at('wrangler.jsonc'), 'utf8');
  const mark = `"database_name": "${NAME}"`;
  if (!base.includes(mark)) stop('wrangler.jsonc 파일이 바뀌어 있어요. 받은 묶음을 새로 풀어 주세요.');
  fs.writeFileSync(at('wrangler.mine.jsonc'), base.replace(mark, `${mark}, "database_id": "${dbId}"`));
  // 설치 암호: 처음이거나 새로 만들라고 했을 때만. 이미 있는 암호는 읽을 수도, 바꾸지도 않는다.
  let code = null, dir = null;
  const extra = [];
  if (!hasCode || flag('--new-code')) {
    code = [0, 0, 0].map(() => String(crypto.randomInt(10000)).padStart(4, '0')).join('-');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gagyebu-'));
    fs.writeFileSync(path.join(dir, 's.json'), JSON.stringify({ SETUP_CODE: code }), { mode: 0o600 });
    extra.push('--secrets-file', path.join(dir, 's.json'));
  }
  const up = await wrangler(['deploy', '--config', at('wrangler.mine.jsonc'), ...extra]);
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  if (up.code) stop('가계부를 올리지 못했어요. 아래 글을 보고 고친 뒤 다시 돌려 주세요.', (up.out.trim().split('\n').slice(-6).join('\n') + '\n' + up.err).trim().split('\n').slice(-30).join('\n'));

  say('6/6 잘 열리는지 확인 (새 주소는 몇 분 걸릴 수 있어요)');
  const check = process.env.INSTALL_CHECK_ORIGIN || origin;
  let state = null;
  for (let i = 0; i < 60 && !state; i++) {
    state = await fetch(check + '/api/passkey', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"state"}', signal: AbortSignal.timeout(10000) })
      .then((r) => (r.ok ? r.json() : null)).then((j) => (typeof j?.setup_needed === 'boolean' ? j : null)).catch(() => null);
    if (!state) await sleep(Number(process.env.INSTALL_CHECK_WAIT || 5000));
  }
  await showResult({ origin, code, state, fresh: !installed });
};

const showResult = async ({ origin, code, state, fresh }) => {
  const { default: qrcode } = await import('qrcode-generator');
  const qr = qrcode(0, 'M'); qr.addData(origin); qr.make();
  const steps = code
    ? (state && !state.setup_needed
      ? ['새 아이폰 카메라로 네모 그림을 비추고, <b>사파리</b>로 열어요.', '공유 버튼에서 <b>홈 화면에 추가</b>를 눌러요.', '홈 화면의 가계부를 열고 <b>폰을 잃어버렸어요</b>를 눌러 설치 암호를 넣어요.']
      : ['아이폰 카메라로 네모 그림을 비추고, <b>사파리</b>로 열어요.', '공유 버튼에서 <b>홈 화면에 추가</b>를 눌러요.', '홈 화면에 생긴 가계부를 열고 설치 암호와 쓰는 사람 이름을 적어요.', '<b>이 기기 등록하기</b>를 누르고 Face ID로 확인하면 끝이에요.'])
    : ['전에 쓰던 대로 홈 화면의 가계부를 열면 돼요. 새 판이 바로 보여요.'];
  const file = at('install-result.html');
  fs.writeFileSync(file, `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>우리 집 가계부 설치</title>
<style>body{font:18px/1.7 system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 20px;color:#222;background:#fff}h1{font-size:26px}svg{width:240px;height:240px}code{font-size:28px;font-weight:700;letter-spacing:1px}small{color:#666}a{word-break:break-all}</style>
<h1>아이폰에서 이어서 해요</h1>${qr.createSvgTag({ cellSize: 6, margin: 12, scalable: true })}
<p><small>주소</small><br><a href="${origin}">${origin}</a></p>${code ? `<p><small>설치 암호 (한 번만 써요)</small><br><code>${code}</code></p>` : ''}
<ol>${steps.map((s) => `<li>${s}</li>`).join('')}</ol>
<p><small>같이 쓰는 사람은 설치 암호 대신 앱에서 만든 <b>기기 등록 코드</b>를 넣어요. 모두 등록했으면 이 파일은 지워도 돼요. 다른 사람에게 보내지 마세요.</small></p></html>\n`, { mode: 0o600 });
  say();
  say(state ? (fresh ? '설치가 끝났어요.' : code ? '설치 암호를 새로 만들었어요.' : '새 판으로 고쳤어요. 기록은 그대로예요.') : '올리기는 끝났는데 주소가 아직 안 열려요. 5분 뒤 아이폰에서 열어 보고, 안 되면 이 명령을 다시 돌려 주세요.');
  say(`주소: ${origin}`);
  if (code) say(`설치 암호: ${code}`);
  say(`아이폰으로 찍을 네모 그림(QR): ${file}`);
  if (!process.env.INSTALL_NO_OPEN) {
    const [c, a] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', `"${file}"`]] : process.platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]];
    try { spawn(c, a, { stdio: 'ignore', detached: true, windowsVerbatimArguments: true, windowsHide: true }).on('error', () => {}).unref(); } catch { /* 창을 못 열어도 위의 주소로 할 수 있다 */ }
  }
  if (!state) process.exitCode = 2;
};

main().catch((e) => {
  console.error('\n멈췄어요: ' + (e instanceof Stop ? e.message : e.stack));
  process.exitCode = 1;
});
