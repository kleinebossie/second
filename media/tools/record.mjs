// Records the shipped side panel and a local analysis board from Chrome, in real time, then cuts the demo videos.
// Usage: see README.md. The model text is whatever Second-1.1-0.8B writes during the take. Nothing is typed in or sped up.
import fs from 'fs'; import path from 'path'; import {execFile,execFileSync} from 'child_process';
import {launch,openPanel,serve,sleep,txt} from './lib.mjs';

const [,,profile,work,outDir]=process.argv; const FPS=60, W=1920, H=1080, PANEL=680, BOARD=W-PANEL, PS=PANEL/400;
const here=path.dirname(new URL(import.meta.url).pathname); const ext=path.resolve(here,'../../extension');
const font=n=>`data:font/woff2;base64,${fs.readFileSync(`${ext}/public/fonts/${n}`).toString('base64')}`;
const FONTS=`@font-face{font-family:Inter;src:url(${font('inter-latin-wght-normal.woff2')});font-weight:100 900}`;
const STAGE=`${FONTS} body{background:#121316!important;overflow:hidden}
 #stage{padding:56px 0 0 72px!important;justify-content:flex-start!important;gap:28px!important}
 .side{width:336px!important;font-family:Inter!important}.tview2{grid-template-columns:52px 1fr 1fr!important;font-size:20px}.game__meta{font-size:19px!important}.cg-wrap coords{font-size:15px!important}.cg-wrap coords.files{bottom:5px!important}.game__meta,.analyse__moves{background:#1c1f28!important;font-family:Inter!important}
 .analyse__moves{max-height:650px;overflow:hidden}move{color:#a2a3ab}move.active{background:#383d4e!important;color:#fbfaf7!important}index{background:transparent!important;color:#6d6e76!important}
 #cap{position:fixed;left:72px;bottom:58px;width:1100px;font:600 36px/1.25 Inter;letter-spacing:-.02em;color:#fbfaf7;transition:opacity .22s}#cap.off{opacity:0}
 #cap small{display:block;font:400 25px/1.4 Inter;letter-spacing:-.01em;color:#a2a3ab;margin-top:4px}`;
const CURSOR=`<svg width="26" height="30" viewBox="0 0 26 30"><path d="M3 2v21l5.6-5 3.6 8.2 4-1.8-3.6-8H20z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

async function screencast(page,dir){ fs.mkdirSync(dir,{recursive:true}); const c=await page.createCDPSession(); const frames=[];
  c.on('Page.screencastFrame',f=>{const n=`${dir}/${String(frames.length).padStart(5,'0')}.jpg`; fs.writeFileSync(n,Buffer.from(f.data,'base64')); frames.push({t:f.metadata.timestamp,n}); c.send('Page.screencastFrameAck',{sessionId:f.sessionId}).catch(()=>{});});
  await c.send('Page.startScreencast',{format:'jpeg',quality:96,everyNthFrame:1}); return {frames,stop:()=>c.send('Page.stopScreencast')}; }
// Variable-rate frames to a constant-rate list: each output tick shows the newest frame at that moment.
function cfr(frames,t0,t1,file){ let i=0,l=''; for(let t=t0;t<t1;t+=1/FPS){ while(i+1<frames.length&&frames[i+1].t<=t) i++; l+=`file '${frames[i].n}'\nduration ${1/FPS}\n`; } fs.writeFileSync(file,l); }

const ctx=await launch({profile,w:BOARD,h:H}); ctx.routes={'/analysis/trap':{ply:4,board:780,moves:'d4 Nf6 Bg5 c6 e3 Qa5+ Nd2 Qxg5'.split(' '),white:'White',black:'Black'},'/analysis/legal':{ply:10,board:780,moves:'e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6 Nxe5 Bxd1 Bxf7+ Ke7 Nd5#'.split(' '),white:'White',black:'Black'},'/live0001':{live:true,ply:12,board:780,moves:'d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6'.split(' '),white:'White',black:'Black'}};
const marks={}; const mark=n=>{marks[n]=Date.now()/1000;};
try{
  const b=ctx.board; await serve(b,ctx.routes);
  await b.evaluateOnNewDocument(css=>{document.addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent=css;document.head.append(s);
    document.body.insertAdjacentHTML('beforeend',`<div id=cap class=off></div>`);});
    addEventListener('DOMContentLoaded',()=>new MutationObserver(()=>{const m=document.querySelector('move.active');if(m)m.parentElement.parentElement.scrollTop=m.offsetTop-m.parentElement.parentElement.offsetTop-250;}).observe(document.querySelector('.tview2'),{subtree:true,attributes:true,attributeFilter:['class']}));},STAGE);
  await b.goto('https://lichess.org/analysis/trap');
  const {p}=await openPanel(ctx,{w:400,h:Math.round(H/PS),scale:PS});
  let cx=700,cy=1000; const track=[]; const place=(x,y)=>track.push([Date.now()/1000,x,y]); // the cursor is drawn after the take, so it stays smooth
  const moveTo=async(x,y,ms=650)=>{const sx=cx,sy=cy,t0=Date.now();for(;;){const k=Math.min(1,(Date.now()-t0)/ms),e=k<.5?4*k**3:1-(-2*k+2)**3/2;cx=sx+(x-sx)*e;cy=sy+(y-sy)*e;place(cx,cy);if(k===1)break;await sleep(6);}};
  const hit=async(pg,sel)=>{const h=await pg.$(sel),r=await h.boundingBox();return pg===p?[BOARD+(r.x+r.width/2)*PS,(r.y+r.height/2)*PS]:[r.x+r.width/2,r.y+r.height/2];};
  const click=async(pg,sel,ms)=>{await moveTo(...await hit(pg,sel),ms);await sleep(140);await pg.$eval(sel,e=>e.click());};
  const cap=async(h,s='')=>{await b.evaluate(()=>document.querySelector('#cap').classList.add('off'));await sleep(200);await b.evaluate((h,s)=>{const c=document.querySelector('#cap');c.innerHTML='';c.append(h);if(s){const e=document.createElement('small');e.textContent=s;c.append(e);}c.classList.remove('off');},h,s);};
  const done=()=>p.waitForFunction(()=>document.querySelector('#output-text').textContent.length>40&&/Ready/.test(document.querySelector('#status-indicator').textContent),{polling:100,timeout:60000});
  const ready=()=>p.waitForFunction(()=>!document.querySelector('#btn-explain-move').disabled&&/Ready/.test(document.querySelector('#status-indicator').textContent),{polling:100,timeout:60000});
  await ready(); await sleep(6000); // let the model warm up before the take, as it would be mid-review
  const rb=await screencast(b,`${work}/b`), rp=await screencast(p,`${work}/p`); await sleep(300); place(cx,cy);
  mark('start'); await cap('White wants to develop.','3. e3 opens the way for the other bishop. That looks natural.'); await sleep(2000);
  await click(b,'move[data-ply="5"]',700); await sleep(1700);
  await p.waitForFunction(()=>/3\. ?e3/.test(document.body.innerText)&&/Blunder/.test(document.body.innerText),{polling:100,timeout:20000}); await sleep(500); // the caption quotes the settled evaluation
  const ev=await p.evaluate(()=>[...document.querySelectorAll('[id*=eval]')].map(e=>e.textContent.trim()).find(t=>/^[+-]\d/.test(t))); 
  if(!(parseFloat(ev)<-2)) throw new Error(`unexpected evaluation ${ev}`);
  await cap(`Stockfish says ${ev}.`,'It does not say why.'); await sleep(2200);
  await click(p,'#btn-explain-move'); mark('explain1'); await sleep(300); await cap('Second explains the move in plain English.','A side panel for Lichess analysis.'); await done(); mark('done1'); await sleep(6000);
  await cap('3... Qa5+ checks the king and hits the bishop.','White cannot save both.'); await click(b,'move[data-ply="6"]',800); await sleep(1700); await click(b,'move[data-ply="7"]',400); await sleep(700); await click(b,'move[data-ply="8"]',300); await sleep(1700);
  await b.goto('https://lichess.org/analysis/legal'); place(cx,cy); await cap('Another game. Black took the queen.','White gave it up on purpose.'); mark('legal'); await ready(); await sleep(1500);
  await p.setOfflineMode(true); await b.setOfflineMode(true);
  await cap('6. Bxf7+','White is a queen down.'); await click(b,'move[data-ply="11"]',800); await sleep(1700); await cap('Now with the network off.','The engine and the model run on your computer.'); await ready(); await sleep(1500);
  await click(p,'#btn-explain-move'); mark('explain2'); await sleep(300); await done(); mark('done2'); await sleep(6000);
  await cap('6... Ke7','The only legal move.'); await click(b,'move[data-ply="12"]',800); await sleep(1300); await click(b,'move[data-ply="13"]',400); await cap('7. Nd5#','This is called L\u00e9gal\u2019s Mate.'); await sleep(2600);
  await p.setOfflineMode(false); await b.setOfflineMode(false); mark('live'); await b.goto('https://lichess.org/live0001'); place(cx,cy); await cap('In a live game it locks.','No engine, no model, no arrows until the game ends.'); await p.waitForFunction(()=>/Locked/.test(document.querySelector('#status-indicator').textContent),{polling:100,timeout:9000}); mark('locked'); await moveTo(900,1010,700); await sleep(3600); mark('end');
  await rb.stop(); await rp.stop();
  console.log(JSON.stringify({eval:ev,marks:Object.fromEntries(Object.entries(marks).map(([k,v])=>[k,+(v-marks.start).toFixed(2)])),boardFps:+(rb.frames.length/(marks.end-marks.start)).toFixed(1),panelFps:+(rp.frames.length/(marks.end-marks.start)).toFixed(1)}));
  const e=await ctx.browser.newPage(); await e.setViewport({width:W,height:H}); const logo=fs.readFileSync(`${ext}/public/icons/logo.svg`,'utf8');
  await e.setContent(`<style>${FONTS} body{margin:0;background:#121316;color:#fbfaf7;font-family:Inter;height:100vh;display:flex;align-items:center;padding-left:200px;gap:56px} svg{width:190px;height:190px} h1{font-size:92px;letter-spacing:-.03em;margin:0;font-weight:650} p{font-size:36px;color:#a2a3ab;margin:14px 0 0;letter-spacing:-.01em} p+p{margin-top:34px;color:#e5c07b;font-size:30px}</style>${logo}<div><h1>Second</h1><p>Explains your finished Lichess games. Free and open source.</p><p>github.com/kleinebossie/second</p><p style="font-size:22px;color:#a2a3ab;margin-top:44px">Recorded in real time on a local demo board, with Second 0.8B.</p></div>`); await e.evaluate(()=>document.fonts.ready); await e.screenshot({path:`${work}/end.png`});
  cfr(rb.frames,marks.start,marks.end,`${work}/b.txt`); cfr(rp.frames,marks.start,marks.end,`${work}/p.txt`); fs.writeFileSync(`${work}/marks.json`,JSON.stringify(marks));
  { const c=await ctx.browser.newPage(); await c.setViewport({width:26,height:30}); await c.setContent(`<style>body{margin:0}svg{display:block}</style>${CURSOR}`); await c.screenshot({path:`${work}/cur.png`,omitBackground:true}); }
  let i=0,cmd=''; for(let t=marks.start;t<marks.end;t+=1/FPS){ while(i+1<track.length&&track[i+1][0]<=t) i++; const [,x,y]=track[i]; cmd+=`${(t-marks.start).toFixed(4)} overlay@cur x ${x.toFixed(1)}, overlay@cur y ${y.toFixed(1)};\n`; } fs.writeFileSync(`${work}/cur.txt`,cmd);
}finally{ await ctx.browser.close(); }
const D=marks.end-marks.start, ff=a=>execFileSync('ffmpeg',['-v','error','-y',...a],{stdio:'inherit'}); fs.mkdirSync(outDir,{recursive:true});
ff(['-f','concat','-safe','0','-i',`${work}/b.txt`,'-f','concat','-safe','0','-i',`${work}/p.txt`,'-loop','1','-t','3.6','-r',`${FPS}`,'-i',`${work}/end.png`,'-loop','1','-r',`${FPS}`,'-i',`${work}/cur.png`,'-filter_complex',
 `[0]scale=${BOARD}:${H}:flags=lanczos,fps=${FPS},setsar=1[b];[1]scale=${PANEL}:${H}:flags=lanczos,fps=${FPS},setsar=1[p];[b][p]hstack=shortest=1,drawbox=x=${BOARD}:y=0:w=1:h=${H}:color=0x383d4e:t=fill,sendcmd=f=${work}/cur.txt[bg];[bg][3]overlay@cur=x=700:y=1000:shortest=1:eval=frame,format=yuv420p[m];[2]format=yuv420p,setsar=1,fps=${FPS}[e];[m][e]xfade=transition=fade:duration=0.35:offset=${(D-0.5).toFixed(2)}[v]`,
 '-map','[v]','-c:v','libx264','-preset','slow','-crf','16','-movflags','+faststart',`${outDir}/second-demo-showcase.mp4`]);
// The short loop for the README and the site: one explanation in real time, then the live lock.
const at=n=>marks[n]-marks.start, cut=`[0]split[x][y];[x]trim=${(at('explain1')-1.3).toFixed(2)}:${(at('done1')+3).toFixed(2)},setpts=PTS-STARTPTS[a];[y]trim=${(at('live')+0.5).toFixed(2)}:${(at('live')+4).toFixed(2)},setpts=PTS-STARTPTS[b];[a][b]concat=n=2`;
const src=`${outDir}/second-demo-showcase.mp4`, loop=`${outDir}/second-demo-12s`;
await Promise.all([['-filter_complex',`${cut},scale=1280:-2:flags=lanczos,fps=30[v]`,'-map','[v]','-c:v','libx264','-preset','slow','-crf','21','-movflags','+faststart',`${loop}.mp4`],
 ['-filter_complex',`${cut},scale=1280:-2:flags=lanczos,fps=30[v]`,'-map','[v]','-c:v','libvpx-vp9','-row-mt','1','-crf','33','-b:v','0',`${loop}.webm`],
 ['-filter_complex',`${cut},scale=960:-2:flags=lanczos,fps=12,split[g][h];[h]palettegen=max_colors=160:stats_mode=diff[q];[g][q]paletteuse=dither=none:diff_mode=rectangle`,`${loop}.gif`]].map(a=>new Promise((ok,no)=>execFile('ffmpeg',['-v','error','-y','-i',src,...a],e=>e?no(e):ok()))));
execFileSync('ffmpeg',['-v','error','-y','-ss','7','-i',`${loop}.mp4`,'-frames:v','1','-q:v','3',`${loop}.jpg`]);
