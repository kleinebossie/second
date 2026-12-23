// node check-update.mjs <old dist> <new dist>: updates the extension while a Lichess board is open, then steps through moves.
// The open page keeps the page bridge of the old version, which a reload would replace.
import fs from 'fs'; import os from 'os'; import path from 'path'; import {fileURLToPath} from 'url'; import {execFileSync} from 'child_process';
const [,,oldDist,newDist]=process.argv, here=path.dirname(fileURLToPath(import.meta.url)), tmp=fs.mkdtempSync(path.join(os.tmpdir(),'second-update-')), live=path.join(tmp,'live');
const prep=dist=>execFileSync(process.execPath,[path.join(here,'prep.mjs'),dist,live]);
prep(oldDist); process.env.EXT=live;
const {launch,openPanel,serve,sleep}=await import('./lib.mjs'), {ROUTES}=await import('./checks.mjs');
const ctx=await launch({profile:path.join(tmp,'profile')}); ctx.routes={...ROUTES};
const version=p=>p.evaluate(()=>chrome.runtime.getManifest().version);
const step=async(p,key,want)=>{await p.evaluate(k=>document.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true})),key);
  await p.waitForFunction(w=>document.querySelector('#selected-move-pill').textContent===w,{timeout:4000,polling:100},want).catch(async()=>{throw new Error(`${key}: expected ${want}, got ${await p.$eval('#selected-move-pill',e=>e.textContent)}`);}); console.log('ok   ',key,want);};
try{
  await serve(ctx.board,ctx.routes); await ctx.board.goto('https://lichess.org/analysis'); let {p}=await openPanel(ctx); await sleep(1500);
  const moves=await ctx.board.$$eval('move san',els=>els.map((e,i)=>`${Math.floor(i/2)+1}${i%2?'...':'.'} ${e.textContent}`)); let ply=await ctx.board.$$eval('move',els=>els.findIndex(e=>e.classList.contains('active')));
  console.log('version',await version(p)); await step(p,'ArrowLeft',moves[--ply]);
  await p.close(); prep(newDist); await ctx.browser.installExtension(live); await sleep(1500);
  ({p}=await openPanel(ctx)); await sleep(1500); console.log('version',await version(p),'(page not reloaded)');
  await step(p,'ArrowLeft',moves[--ply]); await step(p,'ArrowLeft',moves[--ply]); await step(p,'ArrowRight',moves[++ply]);
  console.log('All checks passed');
}catch(e){console.log('FAILED',e.message);process.exitCode=1;}finally{await ctx.browser.close();fs.rmSync(tmp,{recursive:true,force:true});}
