import fs from 'fs'; import {launch,openPanel,serve,sleep} from './lib.mjs'; import {ROUTES,waitFor} from './checks.mjs';
const dir=fs.mkdtempSync('pw-'); const ctx=await launch({profile:dir}); ctx.routes=ROUTES; const b=ctx.board; await serve(b,ROUTES); await b.goto('https://lichess.org/done0001');
const {p,logs}=await openPanel(ctx); console.log('cores',await p.evaluate(()=>navigator.hardwareConcurrency));
await sleep(1500); await p.$eval('#btn-download-model',e=>e.click()); await waitFor(()=>p.$eval('#model-banner',e=>getComputedStyle(e).display==='none'),300000); console.log('loaded');
for(const ply of [31,20,9,24,12,16,18,26]){ await b.evaluate(x=>window.go(x),ply); await sleep(1500); const t=Date.now(); await p.$eval('#btn-explain-move',e=>e.click()); await sleep(300);
 await waitFor(()=>p.$eval('#btn-stop-generation',e=>getComputedStyle(e).display==='none'),60000); const ms=Date.now()-t;
 const last=await p.evaluate(async()=>{const all=await chrome.storage.local.get(null);const e=Object.values(all).filter(x=>x&&x.explanationId||x?.entry).map(x=>x.entry||x).sort((a,b)=>b.timestamp-a.timestamp)[0];return e&&{move:e.moveSan,metrics:e.metrics,prompt:e.prompt?.length};});
 console.log(ply,ms,'ms',JSON.stringify(last),await p.$eval('#output-text',e=>e.innerText.replace(/\s+/g,' ')));}
console.log(logs.filter(l=>/model|limit/i.test(l)).slice(0,6)); await ctx.browser.close(); fs.rmSync(dir,{recursive:true,force:true});
