import {writeFile,mkdir} from 'node:fs/promises';
await mkdir('D:/DSH/daily-checkin/research/kuro2',{recursive:true});
for (const [name,url] of [
 ['wuwa-signin.py','https://cdn.jsdelivr.net/gh/whale9264/WuwaSign@main/wuwa/signin.py'],
 ['wuwa-client.py','https://cdn.jsdelivr.net/gh/whale9264/WuwaSign@main/wuwa/client.py'],
 ['wuwa-README.md','https://cdn.jsdelivr.net/gh/whale9264/WuwaSign@main/README.md'],
 ['kuro-game_sign_in.py','https://cdn.jsdelivr.net/gh/AbyssRei/kuro-auto-signin-py@main/game_sign_in.py'],
 ['tajiduo-TaygedoApi.kt','https://cdn.jsdelivr.net/gh/xaing404/tajiduo_autoCheckin_app@main/app/src/main/java/com/tajiduo/attendance/net/TaygedoApi.kt'],
 ['tajiduo-Protocol.kt','https://cdn.jsdelivr.net/gh/xaing404/tajiduo_autoCheckin_app@main/app/src/main/java/com/tajiduo/attendance/net/Protocol.kt'],
]) { try { const r=await fetch(url,{signal:AbortSignal.timeout(40000)}); const t=await r.text(); console.log(name,r.status,t.length); if(r.ok) await writeFile('D:/DSH/daily-checkin/research/kuro2/'+name,t); } catch(e){console.log(name,e.message)} }
