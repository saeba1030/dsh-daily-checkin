const repos = ['chulingshang/miyoushe-checkin','huututu939/heybox-checkin','chichengzibu/game-checkin','huliaiya/NetEase-Plugin','JimouChen/fk-sign-nte'];
for (const repo of repos) {
  console.log('\n###', repo);
  try {
    const meta = await (await fetch('https://api.github.com/repos/' + repo, { headers: { 'User-Agent': 'dsh-daily-checkin-research' }, signal: AbortSignal.timeout(30000) })).json();
    console.log('branch', meta.default_branch, 'pushed', meta.pushed_at, 'desc', (meta.description||'').slice(0,120));
    if (!meta.default_branch) continue;
    const tree = await (await fetch(`https://api.github.com/repos/${repo}/git/trees/${meta.default_branch}?recursive=1`, { headers: { 'User-Agent': 'dsh-daily-checkin-research' }, signal: AbortSignal.timeout(30000) })).json();
    const paths = (tree.tree || []).filter(x => x.type === 'blob').map(x => `${x.path} (${x.size})`);
    console.log(paths.slice(0, 120).join('\n'));
    if (paths.length > 120) console.log('... total', paths.length);
  } catch (e) { console.log('ERR', e.message); }
}
