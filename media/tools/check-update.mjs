// node check-update.mjs <old dist> <new dist>: what an automatic update does for somebody who used the old version.
// The old version saves settings, a game review, a mistake to practice and model files. The update comes while the panel
// and two pages are open, and the pages are not reloaded. It takes about a minute and uses no chess server.
import fs from 'fs'; import os from 'os'; import path from 'path'; import {fileURLToPath} from 'url'; import {execFileSync} from 'child_process';
const [,,oldDist,newDist]=process.argv, here=path.dirname(fileURLToPath(import.meta.url)), tmp=fs.mkdtempSync(path.join(os.tmpdir(),'second-update-')), live=path.join(tmp,'live');
const prep=dist=>execFileSync(process.execPath,[path.join(here,'prep.mjs'),dist,live]);
prep(oldDist); process.env.EXT=live;
const {launch,openPanel,serve,sleep}=await import('./lib.mjs'), {ROUTES,report,step,waitFor}=await import('./checks.mjs');
const ctx=await launch({profile:path.join(tmp,'profile')}), b=ctx.board; ctx.routes=ROUTES;
const OLD_MODEL=[1,2,3].map(i=>`https://huggingface.co/joebos/Second-1.2-2B-GGUF/resolve/v1.2.0/Second-1.2-2B-Q4_K_M-0000${i}-of-00003.gguf`);
const SAVED={cloudEval:false,autoExplain:true,reviewPromptDismissed:true};
// What 1.2 saved when the 2B model did not fit on the graphics card
const TOO_LARGE={modelSize:'2B',modelSizeExplicit:true,webGpuEnabled:false,webGpuAutoDisabledReason:'WebGPU initialization timed out after 86s',webGpuAutoDisabledAdapter:'intel gen-12lp'};
let p,logs; const open=async()=>{({p,logs}=await openPanel(ctx));}, until=(f,ms)=>waitFor(()=>p.evaluate(f),ms), text=s=>p.$eval(s,e=>e.textContent.trim());
const read=key=>p.evaluate(async k=>(await chrome.storage.local.get(k))[k],key), version=()=>p.evaluate(()=>chrome.runtime.getManifest().version);
const modelFiles=()=>p.evaluate(async()=>{const names=[];try{const root=await navigator.storage.getDirectory();for await(const n of (await root.getDirectoryHandle('cache')).keys())names.push(n);}catch{}return names;});
const press=async(key,want)=>{await p.evaluate(k=>document.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true})),key);await waitFor(async()=>await text('#selected-move-pill')===want,4000).catch(async()=>{throw new Error(`${key}: expected ${want}, got ${await text('#selected-move-pill')}`);});};
const arrows=()=>b.$$eval('#second-board-overlay',els=>els.map(e=>e.querySelectorAll('path').length));
const isReviewed=()=>/accuracy/.test(document.querySelector('#btn-review-black').textContent)&&['#btn-review-start','#review-progress'].every(id=>document.querySelector(id).style.display==='none');
let accuracy;
try{
  await serve(b,ROUTES); await b.goto('https://lichess.org/slip0001'); await open(); const before=await version();
  await step(`${before}: reviews a game`,async()=>{await until(()=>document.querySelector('#review-panel').style.display!=='none'&&document.querySelector('#btn-review-start').style.display!=='none');await p.click('#btn-review-start');await until(isReviewed,90000);accuracy=await text('#btn-review-black');});
  await step(`${before}: saves a mistake to practice`,async()=>{await p.click('#btn-review-black');await p.click('#btn-review-practice');await until(()=>document.querySelector('#btn-practice-answer').offsetHeight>0);await p.click('#btn-practice-answer');
    await waitFor(async()=>(await read('second_old_mistakes'))?.length>0);await p.click('#btn-practice-end');
    await p.evaluate(async()=>{const k='second_old_mistakes',saved=(await chrome.storage.local.get(k))[k];saved.forEach(m=>{m.due=1;});await chrome.storage.local.set({[k]:saved});});});
  await step(`${before}: saves settings and model files`,async()=>{
    await p.evaluate(async s=>{const k='second_settings';await chrome.storage.local.set({[k]:{...(await chrome.storage.local.get(k))[k],...s}});},{...SAVED,...TOO_LARGE});
    await p.evaluate(async urls=>{const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('cache',{create:true});
      const put=async(name,data)=>{const w=await (await dir.getFileHandle(name,{create:true})).createWritable();await w.write(data);await w.close();};
      for(const u of urls){const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-1',new TextEncoder().encode(u)))].map(x=>x.toString(16).padStart(2,'0')).join(''),name=`${hash}_${u.split('/').pop()}`;
        await put(name,new Uint8Array(1e6));await put(`__metadata__${name}`,JSON.stringify({originalURL:u,originalSize:1e6,etag:'"x"'}));}},OLD_MODEL);});
  await b.goto('https://lichess.org/analysis'); await waitFor(async()=>(await arrows())[0]>0);

  prep(newDist); await ctx.browser.installExtension(live); await sleep(1500); if(!p.isClosed()) await p.close();
  await open(); const now=await version(); console.log(`      updated from ${before} to ${now}, without a reload of the page`);
  await step('grades the move, with one set of arrows',async()=>{await until(()=>/Blunder/.test(document.querySelector('#engine-intel-strip').parentElement.innerText));await waitFor(async()=>{const a=await arrows();return a.length===1&&a[0]>0;},5000);});
  await step('explains by itself without a model, as the old settings say',()=>until(()=>/Nf6/.test(document.querySelector('#output-text').innerText)&&!document.querySelector('#btn-more-detail').disabled&&document.querySelector('#output-text').innerText.split(' ').length>12));
  await step('steps through the moves',async()=>{const moves=await b.$$eval('move san',els=>els.map((e,i)=>`${Math.floor(i/2)+1}${i%2?'...':'.'} ${e.textContent}`));let ply=7;
    await press('ArrowLeft',moves[--ply]);await press('ArrowLeft',moves[--ply]);await press('ArrowRight',moves[++ply]);});
  await step('offers the new model as an update',async()=>{if(await text('#model-banner-title')!=='Update the AI model') throw new Error(await text('#model-banner-title'));});
  await step('keeps the settings, but not the block on the graphics card',async()=>{await p.click('#btn-settings-open');const shown=await p.evaluate(()=>['cloud-eval','auto-explain'].map(id=>document.querySelector(`#setting-${id}`).checked));if(shown.join()!=='false,true') throw new Error(shown.join());
    await p.evaluate(()=>{document.querySelector('#setting-board-arrows').click();document.querySelector('#setting-board-arrows').click();});await sleep(300);await p.click('#btn-settings-close');
    const s=await read('second_settings');if(Object.entries(SAVED).some(([k,v])=>s[k]!==v)||Object.keys(TOO_LARGE).some(k=>k in s)) throw new Error(JSON.stringify(s));});
  await step('shows the saved review at once',async()=>{await b.goto('https://lichess.org/slip0001');await until(isReviewed,5000);if(await text('#btn-review-black')!==accuracy) throw new Error(`${accuracy} became ${await text('#btn-review-black')}`);});
  await step('offers the saved mistake',()=>until(()=>/\(1\)/.test(document.querySelector('#btn-old-mistakes').textContent)&&document.querySelector('#btn-old-mistakes').offsetHeight>0,5000));
  await step('deletes the old model files when the download starts',async()=>{await p.click('#btn-download-model');await waitFor(async()=>!(await modelFiles()).some(n=>/Second-1\.2/.test(n)),5000);});
  await step('no script errors or blocked scripts',async()=>{const bad=logs.filter(l=>/PAGEERROR|Content Security Policy/.test(l));if(bad.length) throw new Error(bad.join(' | '));});
}finally{await ctx.browser.close();
  try{fs.rmSync(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:100});}catch(e){console.log(`left ${tmp}: ${e.message}`);}}
report();
