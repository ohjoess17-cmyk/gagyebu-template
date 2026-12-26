// 설치 프로그램 시험: 가짜 Cloudflare에 진짜 wrangler로 올려 본다. 이 폴더가 아니라 임시 사본에서 돌린다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fakeCloudflare } from './fake-cloudflare.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gagyebu-install-'));
let n = 0;
const copy = () => { // 이름에 빈칸과 한글이 있는 폴더
  const dir = path.join(tmp, `우리 집 가계부 ${++n}`);
  fs.mkdirSync(dir);
  for (const f of ['install.mjs', 'package.json', 'package-lock.json', 'wrangler.jsonc', 'src', 'public']) fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  return dir;
};
const install = (dir, cf, ...args) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['install.mjs', ...args], { cwd: dir, env: { ...process.env, CLOUDFLARE_API_BASE_URL: cf.api, CLOUDFLARE_API_TOKEN: 'x', CLOUDFLARE_ACCOUNT_ID: '', INSTALL_CHECK_ORIGIN: cf.app, INSTALL_CHECK_WAIT: '50', INSTALL_NO_OPEN: '1', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' } });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => resolve({ code, out, setup: out.match(/설치 암호: ([\d-]+)/)?.[1] }));
});
const page = (dir) => fs.readFileSync(path.join(dir, 'install-result.html'), 'utf8');
const cases = {
  '새로 설치, 새 판으로 고치기, 암호 새로 만들기': async () => {
    const cf = await fakeCloudflare(), dir = copy();
    const a = await install(dir, cf);
    assert.equal(a.code, 0, a.out); assert.match(a.out, /설치가 끝났어요/);
    assert.match(cf.st.sub, /^home-[0-9a-f]{8}$/); assert.match(a.setup, /^\d{4}-\d{4}-\d{4}$/);
    assert.equal(cf.st.code, a.setup); assert.deepEqual(cf.st.crons, ['* * * * *']); assert.equal(cf.st.db.length, 1);
    assert.equal(cf.st.bindings[0].database_id, cf.st.db[0].uuid);
    assert.ok(page(dir).includes(a.setup) && page(dir).includes('<svg') && page(dir).includes(`https://gagyebu.${cf.st.sub}.workers.dev`));
    // 다른 폴더에 푼 새 판으로 다시 돌려도 같은 데이터베이스, 같은 암호
    cf.st.used = true; const dir2 = copy(); const b = await install(dir2, cf);
    assert.equal(b.code, 0, b.out); assert.match(b.out, /기록은 그대로/); assert.equal(b.setup, undefined);
    assert.equal(cf.st.code, a.setup); assert.equal(cf.st.db.length, 1); assert.equal(cf.st.bindings.length, 2);
    const c = await install(dir2, cf, '--new-code');
    assert.equal(c.code, 0, c.out); assert.notEqual(c.setup, a.setup); assert.equal(cf.st.code, c.setup); assert.match(page(dir2), /폰을 잃어버렸어요/);
    cf.close();
  },
  '하다 끊긴 설치 이어 하기': async () => {
    const cf = await fakeCloudflare({ failUpload: true }), dir = copy();
    const a = await install(dir, cf);
    assert.equal(a.code, 1); assert.match(a.out, /올리지 못했어요[\s\S]*upload failed for the test/); assert.equal(a.setup, undefined);
    cf.st.failUpload = false; const b = await install(dir, cf);
    assert.equal(b.code, 0, b.out); assert.equal(cf.st.db.length, 1); assert.equal(cf.st.code, b.setup);
    cf.close();
  },
  '남의 것을 덮어쓰지 않기, 계정과 주소 고르기': async () => {
    const other = await fakeCloudflare({ bindings: [{ name: 'KV', type: 'kv_namespace' }] });
    const a = await install(copy(), other);
    assert.equal(a.code, 1); assert.match(a.out, /다른 앱이 이미/); assert.equal(other.st.uploads, 0); assert.equal(other.st.db.length, 0); other.close();
    const db = await fakeCloudflare({ db: [{ uuid: '99999999-2222-3333-4444-555555555555', name: 'gagyebu' }], tables: ['orders'] });
    const b = await install(copy(), db);
    assert.equal(b.code, 1); assert.match(b.out, /다른 데이터베이스가 이미/); assert.equal(db.st.uploads, 0); db.close();
    const many = await fakeCloudflare({ accounts: 2 }), dir = copy();
    const c = await install(dir, many);
    assert.equal(c.code, 1); assert.match(c.out, /--account a{32}[\s\S]*--account b{32}/); assert.equal(many.st.uploads, 0);
    const d = await install(dir, many, '--account', 'b'.repeat(32), '--address', 'taken');
    assert.equal(d.code, 1); assert.match(d.out, /이미 다른 사람이 쓰는 주소/);
    const e = await install(dir, many, '--account', 'b'.repeat(32), '--address', 'our-home');
    assert.equal(e.code, 0, e.out); assert.match(e.out, /https:\/\/gagyebu\.our-home\.workers\.dev/); many.close();
  },
};
try {
  await Promise.all(Object.entries(cases).map(async ([name, fn]) => { await fn(); console.log('  ok', name); }));
  console.log('install: 모두 통과');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
