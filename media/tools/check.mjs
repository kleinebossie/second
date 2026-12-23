// Browser check: loads the built extension in Chrome, without a model, and checks the lock and the engine result.
// Usage: EXT=/tmp/second-build node check.mjs. It takes about 20 seconds and uses no Lichess server.
import fs from 'fs'; import os from 'os'; import path from 'path';
import {launch,openPanel,serve,sleep,txt} from './lib.mjs';
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'second-check-')); let failed=0;
const ctx=await launch({profile}); const b=ctx.board;
const petrov='e4 e5 Nf3 Nf6 Nxe5 Nxe4 Qe2 Nf6 Nc6+'.split(' ');
ctx.routes={'/analysis':{ply:8,moves:petrov},'/live0001':{live:true,ply:4},'/done0001':{ply:31},'/mate0001':{ply:33},'/training':{ply:4},'/analysis/atomic':{ply:4,variant:'atomic'},'/analysis/ending':{ply:1,start:'4k3/8/8/8/8/8/4P3/4K2R w K - 0 1',moves:['Rh8+','Kd7']},'/':{ply:0}};
const step=async(name,run)=>{const t=Date.now();try{await run();console.log(`ok    ${name} (${Date.now()-t} ms)`);}catch(e){failed++;console.log(`FAIL  ${name}: ${e.message}`);}};
try{
  await serve(b,ctx.routes); await b.goto('https://lichess.org/analysis'); const {p,logs}=await openPanel(ctx);
  const until=(f,ms=20000)=>p.waitForFunction(f,{polling:50,timeout:ms});
  const locked=async()=>{if(!await p.$eval('#btn-explain-move',e=>e.disabled)) throw new Error('Explain is still enabled');if(await p.$eval('#engine-intel-strip',e=>e.style.display!=='none')) throw new Error('an engine result is visible');};
  const go=async u=>{await b.goto('https://lichess.org'+u);};
  await step('analysis board: Stockfish grades 4... Nf6 as a blunder',()=>until(()=>/Nf6/.test(document.body.innerText)&&/Blunder/.test(document.body.innerText)));
  await step('live game: locks',async()=>{await go('/live0001');await until(()=>/Locked/.test(document.querySelector('#status-indicator').textContent),5000);await sleep(1500);await locked();});
  await step('finished game: unlocks and grades 16. Qb8+',async()=>{await go('/done0001');await until(()=>/Qb8/.test(document.body.innerText)&&/Only move|Best/.test(document.body.innerText));});
  await step('checkmate on the board: shows it at once',async()=>{await go('/mate0001');await until(()=>document.querySelector('#eval-score-badge').textContent==='#',3000);});
  await step('puzzle: locks',async()=>{await go('/training');await until(()=>/Locked/.test(document.querySelector('#status-indicator').textContent),5000);await sleep(800);await locked();});
  await step('home page: off, and it does not mention a live game',async()=>{await go('/analysis');await until(()=>/Blunder/.test(document.body.innerText));await go('/');await until(()=>/Off/.test(document.querySelector('#status-indicator').textContent),5000);await locked();const t=await p.evaluate(()=>document.body.innerText);if(/live game/i.test(t)) throw new Error('the text mentions a live game');});
  await step('move to a live game without a page load: locks',async()=>{await go('/analysis');await until(()=>/Blunder/.test(document.body.innerText));await b.evaluate(()=>history.pushState({},'','/live0001'));await until(()=>/Locked/.test(document.querySelector('#status-indicator').textContent),5000);await sleep(1500);await locked();});
  await step('game with its own start position: grades 1. Rh8+',async()=>{await go('/analysis/ending');await until(()=>/1\. ?Rh8\+/.test(document.body.innerText)&&/Best|Good|Only move|Inaccuracy|Mistake|Blunder/.test(document.querySelector('#engine-intel-strip').parentElement.innerText));});
  await step('atomic chess: off',async()=>{await go('/analysis/atomic');await until(()=>/atomic/i.test(document.body.innerText));await sleep(800);await locked();});
  await step('no script errors or blocked scripts',async()=>{const bad=logs.filter(l=>/PAGEERROR|Content Security Policy/.test(l));if(bad.length) throw new Error(bad.join(' | '));});
}finally{await ctx.browser.close();
  // Windows can keep the profile files open for a moment after Chrome exits. A leftover temp folder is not a failed check.
  try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100});}catch(e){console.log(`left ${profile}: ${e.message}`);}}
process.exitCode=failed?1:0; console.log(failed?`${failed} failed`:'All checks passed');
