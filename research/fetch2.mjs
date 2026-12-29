import { writeFile } from 'node:fs/promises';
const out = 'D:/DSH/daily-checkin/research/';
const items = [
  ['yysls-index.js', 'https://cdn.jsdelivr.net/gh/zyp1573/yysls-sign@master/index.js'],
  ['yysls-config.js', 'https://cdn.jsdelivr.net/gh/zyp1573/yysls-sign@master/config.js'],
  ['yysls-package.json', 'https://cdn.jsdelivr.net/gh/zyp1573/yysls-sign@master/package.json'],
  ['astr-get_token.js', 'https://cdn.jsdelivr.net/gh/Lin-chiyu/astr_yysls_query@main/tools/get_token.js'],
];
for (const [name, url] of items) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
    const text = await r.text();
    if (!r.ok) { console.log(name, 'HTTP', r.status, text.slice(0, 200)); continue; }
    await writeFile(out + name, text, 'utf8');
    console.log(name, 'OK', text.length);
  } catch (e) { console.log(name, 'ERR', e.message); }
}
try {
  const r = await fetch('https://api.github.com/search/repositories?q=' + encodeURIComponent('米游社 签到') + '&sort=updated&per_page=15', { headers: { 'User-Agent': 'dsh-daily-checkin-research' }, signal: AbortSignal.timeout(30000) });
  console.log('search status', r.status);
  if (r.ok) { const j = await r.json(); for (const x of j.items ?? []) console.log(x.full_name, x.pushed_at, x.stargazers_count, (x.description || '').slice(0, 60)); }
  else console.log((await r.text()).slice(0, 200));
} catch (e) { console.log('search ERR', e.message); }
