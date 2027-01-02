// 폰 알림 시험: 물어본 뒤 45초가 지나도 답이 없을 때만, 한 번만, 올바른 서명으로 보낸다. (메모리 데이터베이스)
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureSchema, makeDb } from '../src/db.mjs';
import { notifyDue } from '../src/push-due.mjs';
import { build as buildRecord } from '../src/record.mjs';

const lite = new DatabaseSync(':memory:');
const wrap = (sql, args = []) => ({
  bind: (...a) => wrap(sql, a),
  async all() { return { results: lite.prepare(sql).all(...args) }; },
  async first() { return lite.prepare(sql).get(...args) ?? null; },
});
const d1 = { prepare: (sql) => wrap(sql), batch: (list) => Promise.all(list.map((s) => s.all())) };
await ensureSchema(d1);
const db = makeDb(d1);
const ok = (r) => { assert.equal(r.error, null, r.error?.message); return r.data; };
ok(await db.from('members').insert({ id: 1, name: '하늘', user_id: 'u1' }));
ok(await db.from('app_meta').upsert({ key: 'origin', value: 'https://home.example.com' }));
const { sha256Hex } = await import('../src/db.mjs');
ok(await db.from('shortcut_tokens').insert({ member_id: 1, user_id: 'u1', token_hash: await sha256Hex('gk_T') }));
const record = buildRecord(db);
const send = (body) => record(new Request('https://home.example.com/api/record', { method: 'POST', body: JSON.stringify({ token: 'gk_T', ...body }) })).then((r) => r.json());

const sent = [];
const fetchImpl = async (url, init) => { sent.push({ url, init }); return new Response('', { status: 201 }); };
const later = (s) => Date.now() + s * 1000;

// 알림을 켠 폰이 없으면 아무것도 남기지 않는다
await send({ text: '1,000원 승인 하늘카페', ask: true });
assert.equal(ok(await db.from('push_asks').select('*')).length, 0);

ok(await db.from('push_subscriptions').insert({ member_id: 1, endpoint: 'https://web.push.apple.com/abc' }));
await send({ text: '2,000원 승인 하늘카페', ask: true });
await send({ text: '3,000원 승인 바다서점', ask: true });
await send({ text: '3,000원 승인 바다서점', category: '분류 없이 기록' }); // 답한 것은 알리지 않는다
assert.equal(await notifyDue(db, { fetchImpl, now: later(20) }), 0, '45초 전에는 보내지 않는다');
assert.equal(await notifyDue(db, { fetchImpl, now: later(50) }), 1);
assert.equal(sent.length, 1);
assert.equal(await notifyDue(db, { fetchImpl, now: later(120) }), 0, '한 번만');
assert.equal(sent[0].init.body, undefined, '지출 내용은 싣지 않는다');
// 애플은 Topic이 붙은 알림을 거절한다
assert.equal(Object.keys(sent[0].init.headers).some((k) => k.toLowerCase() === "topic"), false);
const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(sent[0].init.headers.Authorization);
const [h, c, sig] = jwt.split('.');
const key = await crypto.subtle.importKey('raw', Buffer.from(k, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(sig, 'base64url'), Buffer.from(`${h}.${c}`)));
const claims = JSON.parse(Buffer.from(c, 'base64url'));
assert.deepEqual([claims.aud, claims.sub], ['https://web.push.apple.com', 'https://home.example.com']);
console.log('push OK');
