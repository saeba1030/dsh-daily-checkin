import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
const out = 'D:/DSH/daily-checkin/research/';
const items = [
  ['nte.py', 'https://cdn.jsdelivr.net/gh/Candy-QAQ/NTE-Auto-Sign@main/nte.py'],
  ['nte-add-account.py', 'https://cdn.jsdelivr.net/gh/Candy-QAQ/NTE-Auto-Sign@main/add_account.py'],
  ['kuro-signin-flows.md', 'https://cdn.jsdelivr.net/gh/WhyPilotXia/kuro-analyze@main/sanitized/kuro-signin-flows.md'],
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
