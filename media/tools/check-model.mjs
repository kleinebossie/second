// Model check: in the built extension in Chrome, downloads a model from Hugging Face, explains two moves with it and makes the first text longer.
// Usage: EXT=/tmp/second-build node check-model.mjs [2B]. It downloads 0.5 or 1.2 GB and uses no chess server.
import fs from 'fs'; import os from 'os'; import path from 'path';
import {launch,openPanel,serve,sleep} from './lib.mjs';
import {ROUTES,step,waitFor,report} from './checks.mjs';
const size=process.argv[2]||'0.8B',profile=fs.mkdtempSync(path.join(os.tmpdir(),'second-model-'));
const ctx=await launch({profile}); const b=ctx.board; ctx.routes=ROUTES;
try{
  await serve(b,ctx.routes); await b.goto('https://lichess.org/analysis'); const {p,logs}=await openPanel(ctx);
  const text=s=>p.$eval(s,e=>e.innerText.replace(/\s+/g,' ').trim()),click=s=>p.$eval(s,e=>e.click());
  const written=async()=>{await sleep(500); await waitFor(async()=>await p.$eval('#btn-stop-generation',e=>getComputedStyle(e).display==='none')&&await text('#status-indicator')==='Ready',300000);
    const t=await text('#output-text'); console.log('      '+t); if(t.split(' ').length<15) throw new Error('no explanation'); return t;};
  const names=(t,...sans)=>{if(!sans.some(s=>t.includes(s))) throw new Error('it names none of '+sans);};
  if(size==='2B') await p.$eval('#setting-model',s=>{s.value='2B';s.dispatchEvent(new Event('change',{bubbles:true}));});
  await sleep(2000);
  await step(`downloads and starts ${size}`,async()=>{await click('#btn-download-model'); await waitFor(()=>p.$eval('#model-banner',e=>getComputedStyle(e).display==='none'),1200000);});
  let short='';
  await step('explains 4... Nf6',async()=>{await click('#btn-explain-move'); short=await written(); names(short,'Nf6','Nc6','Qe7');});
  await step('Longer: writes more',async()=>{await click('#btn-more-detail'); if((await written()).length<=short.length) throw new Error('it is not longer');});
  await step('explains 16. Qb8+ in a finished game',async()=>{await b.goto('https://lichess.org/done0001'); await waitFor(async()=>/Qb8/.test(await text('body'))&&!await p.$eval('#btn-explain-move',e=>e.disabled)); await click('#btn-explain-move'); names(await written(),'Qb8','Rd8','Nxb8');});
  await step('no script errors or blocked scripts',async()=>{const bad=logs.filter(l=>/PAGEERROR|Content Security Policy/.test(l)); if(bad.length) throw new Error(bad.join(' | '));});
}finally{await ctx.browser.close(); try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100});}catch(e){console.log(`left ${profile}: ${e.message}`);}}
report();
