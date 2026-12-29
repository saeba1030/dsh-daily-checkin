const repos = [['whale9264/WuwaSign','main'],['AbyssRei/kuro-auto-signin-py','main'],['mxyooR/Kuro-autosignin','main'],['xaing404/tajiduo_autoCheckin_app','main']];
for (const [repo, branch] of repos) {
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/git/trees/${branch}?recursive=1`, { headers: { 'user-agent': 'node' } });
    const j = await r.json();
    console.log('###', repo, r.status, (j.tree||[]).length);
    for (const n of (j.tree||[])) if (n.type === 'blob' && /\.(py|js|ts|kt|go|rs|md|json|yaml|yml)$/i.test(n.path)) console.log(n.path, n.size);
  } catch(e) { console.log(repo, e.message) }
}
