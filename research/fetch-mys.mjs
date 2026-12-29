import { writeFile, mkdir } from 'node:fs/promises';
const out = 'D:/DSH/daily-checkin/research/mys/';
await mkdir(out, { recursive: true });
const base = 'https://cdn.jsdelivr.net/gh/chulingshang/miyoushe-checkin@main/';
const items = [
  ['dsh-index.js', 'dsh-miyoushe-checkin/index.js'],
  ['dsh-README.md', 'dsh-miyoushe-checkin/README.md'],
  ['dsh-package.json', 'dsh-miyoushe-checkin/package.json'],
  ['dsh-patch.yml', 'dsh-miyoushe-checkin/cordis.patch.yml'],
  ['dsh-qr.js', 'dsh-miyoushe-checkin/qr.js'],
  ['MysApi.kt', 'miyoushe-android/app/src/main/java/com/example/miyoushecheckin/core/MysApi.kt'],
  ['MysClient.kt', 'miyoushe-android/app/src/main/java/com/example/miyoushecheckin/core/MysClient.kt'],
  ['CheckinRunner.kt', 'miyoushe-android/app/src/main/java/com/example/miyoushecheckin/core/CheckinRunner.kt'],
  ['DsSigner.kt', 'miyoushe-android/app/src/main/java/com/example/miyoushecheckin/core/DsSigner.kt'],
  ['RewardLogic.kt', 'miyoushe-android/app/src/main/java/com/example/miyoushecheckin/core/RewardLogic.kt'],
  ['repo-README.md', 'README.md'],
];
for (const [name, p] of items) {
  try {
    const r = await fetch(base + p, { signal: AbortSignal.timeout(60000) });
    const text = await r.text();
    if (!r.ok) { console.log(name, 'HTTP', r.status, text.slice(0, 100)); continue; }
    await writeFile(out + name, text, 'utf8');
    console.log(name, 'OK', text.length);
  } catch (e) { console.log(name, 'ERR', e.message); }
}
