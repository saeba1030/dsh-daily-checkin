const queries = ['燕云十六声 签到', '燕云 自动签到', 'yysls sign', '燕云十六声 小程序'];
for (const q of queries) {
  console.log('\n###', q);
  try {
    const r = await fetch('https://api.github.com/search/repositories?q=' + encodeURIComponent(q) + '&sort=updated&per_page=10', { headers: { 'User-Agent': 'dsh-daily-checkin-research' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) { console.log('HTTP', r.status, (await r.text()).slice(0, 200)); continue; }
    const j = await r.json();
    for (const x of j.items ?? []) console.log(x.full_name, '|', x.pushed_at, '|', x.stargazers_count, '|', (x.description || '').slice(0, 90));
  } catch (e) { console.log('ERR', e.message); }
}
