import { writeFile, mkdir } from 'node:fs/promises';
const out = 'D:/DSH/daily-checkin/research/extra/';
await mkdir(out, { recursive: true });
const items = [
  ['KuroClient.kt', 'https://cdn.jsdelivr.net/gh/huututu939/heybox-checkin@main/app/src/main/java/com/heybox/checkin/core/platform/kuro/KuroClient.kt'],
  ['MihoyoClient.kt', 'https://cdn.jsdelivr.net/gh/huututu939/heybox-checkin@main/app/src/main/java/com/heybox/checkin/core/platform/mihoyo/MihoyoClient.kt'],
  ['yysls-index.js', 'https://cdn.jsdelivr.net/gh/zyp1573/yysls-sign@master/index.js'],
  ['yysls-config.js', 'https://cdn.jsdelivr.net/gh/zyp1573/yysls-sign@master/config.js'],
  ['yysls-README.md', 'https://cdn.jsdelivr.net/gh/zyp1573/yysls-sign@master/README.md'],
  ['kuro-readme.md', 'https://cdn.jsdelivr.net/gh/WhyPilotXia/kuro-analyze@main/README.md'],
  ['ntE-add-account.py', 'https://cdn.jsdelivr.net/gh/Candy-QAQ/NTE-Auto-Sign@main/add_account.py'],
];
for (const [name, url] of items) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(45000) });
    const text = await r.text();
    if (!r.ok) { console.log(name, 'HTTP', r.status, text.slice(0,80)); continue; }
    await writeFile(out + name, text, 'utf8');
    console.log(name, 'OK', text.length);
  } catch (e) { console.log(name, 'ERR', e.message); }
}
