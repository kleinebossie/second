// Demo check: opens a built web demo in Chrome, explains a pasted game without the model, and with MODEL=1 also with it.
// Usage: DEMO=../../demo_space/dist_static node check-demo.mjs. With MODEL=1 it downloads 0.5 GB.
import fs from 'fs'; import http from 'http'; import path from 'path';
import puppeteer from 'puppeteer';
import {step,waitFor,report} from './checks.mjs';
const root=path.resolve(process.env.DEMO??'../../demo_space/dist_static'),TYPES={'.html':'text/html','.js':'text/javascript','.wasm':'application/wasm'};
const server=http.createServer((q,r)=>{
  const f=path.join(root,decodeURIComponent(new URL(q.url,'http://x').pathname).replace(/\/$/,'/index.html'));
  if(!f.startsWith(root)||!fs.existsSync(f)){r.writeHead(404).end();return;}
  const size=fs.statSync(f).size,m=/bytes=(\d+)-(\d*)/.exec(q.headers.range??''),from=m?+m[1]:0,to=m&&m[2]?+m[2]:size-1;
  r.writeHead(m?206:200,{'content-type':TYPES[path.extname(f)]??'application/octet-stream','content-length':to-from+1,'accept-ranges':'bytes',...(m&&{'content-range':`bytes ${from}-${to}/${size}`})});
  if(q.method==='HEAD') r.end(); else fs.createReadStream(f,{start:from,end:to}).pipe(r);
});
await new Promise(ok=>server.listen(+(process.env.PORT??8765),'127.0.0.1',ok));
const browser=await puppeteer.launch({...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'}),headless:true}); const p=await browser.newPage(); const errors=[]; p.on('pageerror',e=>errors.push(e.message));
try{
  await p.goto(`http://127.0.0.1:${server.address().port}/`); const text=s=>p.$eval(s,e=>e.innerText.trim());
  const idle=()=>waitFor(async()=>!await p.$eval('#btn-explain',e=>e.disabled),240000);
  const load=async t=>{await p.$eval('#chess-input',(e,v)=>{e.value=v;},t); await p.click('#btn-parse');};
  const explain=async(detail,pick)=>{
    await p.select('#detail-select',detail); if(pick) await p.select('#move-select',pick); await p.click('#btn-explain'); await idle();
    const t=await text('#output'); console.log(`      [${await text('#verdict')}] ${t.replace(/\s+/g,' ')} (${await text('#status')})`);
    if(t.split(' ').length<12||/Could not/.test(t)) throw new Error('no explanation'); return t;};
  await step('shows a saved example',async()=>{if((await text('#output')).length<60) throw new Error('empty');});
  await step('explains a pasted game without the model',async()=>{await load('1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 Nxe4'); const t=await explain('short','7'); if(!/Nxe4/.test(t)||!/from code/.test(t)) throw new Error('wrong text');});
  await step('goes on in the long text',async()=>{await explain('long','7'); if((await p.$$('#output p')).length!==2) throw new Error('no second part');});
  await step('explains a position',async()=>{await load('r1bqkb1r/pppp1ppp/2n2n2/4p1N1/2B1P3/8/PPPP1PPP/RNBQK2R b KQkq - 5 4'); await explain('short');});
  if(process.env.MODEL) await step('says it in other words with the model',async()=>{
    const before=await text('#output p'); await p.click('.output-callout button');
    await waitFor(async()=>/loaded locally|Done/.test(await text('#status')),600000); await new Promise(ok=>setTimeout(ok,500)); await idle();
    const after=await text('#output p'); console.log('      '+after); if(after===before) throw new Error('still the text from code'); await explain('long');});
  await step('no script errors',()=>{if(errors.length) throw new Error(errors.join(' | '));});
}finally{await browser.close(); server.close();}
report();
