// 시험을 차례로 돌린다: npm install 뒤에 npm test
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
for (const name of ['calc', 'parse', 'push', 'install', 'server']) {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL(`./${name}.test.mjs`, import.meta.url))], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
