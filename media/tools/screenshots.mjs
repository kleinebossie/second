// Photographs the shipped side panel for the store: five 1280x800 screenshots, two promo tiles and the social preview.
// Usage: see README.md. All panel content is real output from the build in EXT.
import fs from 'fs'; import path from 'path';
import {launch,openPanel,serve,sleep} from './lib.mjs';
const [,,profile,out]=process.argv; const here=path.dirname(new URL(import.meta.url).pathname), ext=path.resolve(here,'../../extension');
const font=n=>`data:font/woff2;base64,${fs.readFileSync(`${ext}/public/fonts/${n}`).toString('base64')}`;
const FONT=`@font-face{font-family:Inter;src:url(${font('inter-latin-wght-normal.woff2')});font-weight:100 900}`;
const logo=fs.readFileSync(`${ext}/public/icons/logo.svg`,'utf8');
const W=1280,H=800,PANEL=500,PS=PANEL/400;
const STAGE=`${FONT} body{background:#121316!important;overflow:hidden}#stage{padding:128px 0 0 40px!important;justify-content:flex-start!important}.side{display:none}.cg-wrap coords{font-size:14px!important}.cg-wrap coords.files{bottom:5px!important}
 #head{position:fixed;left:40px;top:34px;width:710px;font:650 34px/1.2 Inter;letter-spacing:-.025em;color:#fbfaf7}#head small{display:block;font:400 18px/1.4 Inter;letter-spacing:-.005em;color:#a2a3ab;margin-top:6px}`;
const TRAP='d4 Nf6 Bg5 c6 e3 Qa5+ Nd2 Qxg5'.split(' '), CARO='e4 c6 d4 d5 Nc3 dxe4 Nxe4 Nd7 Qe2 Ngf6 Nd6#'.split(' '), B=636;
const ctx=await launch({profile,w:W-PANEL,h:H});
let side;
ctx.routes={'/analysis/trap':{ply:5,board:B,moves:TRAP},'/analysis/legal':{ply:11,board:B,moves:'e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6 Nxe5 Bxd1 Bxf7+ Ke7 Nd5#'.split(' ')},'/analysis/caro':{ply:10,board:B,moves:CARO},'/live0001':{live:true,ply:12,board:B,moves:'d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6'.split(' ')}};
try{
  const b=ctx.board; await serve(b,ctx.routes);
  await b.evaluateOnNewDocument(css=>addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent=css;document.head.append(s);document.body.insertAdjacentHTML('beforeend','<div id=head></div>');}),STAGE);
  await b.goto('https://lichess.org/analysis/trap'); const {p}=await openPanel(ctx,{w:400,h:H/PS,scale:PS}); side=p;
  const head=(h,s)=>b.evaluate((h,s)=>{const e=document.querySelector('#head');e.textContent=h;const m=document.createElement('small');m.textContent=s;e.append(m);},h,s);
  const explain=async()=>{await p.waitForFunction(()=>!document.querySelector('#btn-explain-move').disabled,{polling:100,timeout:60000});await p.$eval('#btn-explain-move',e=>e.click());await sleep(400);await p.waitForFunction(()=>document.querySelector('#output-text').textContent.length>40&&/Ready/.test(document.querySelector('#status-indicator').textContent),{polling:100,timeout:30000});await p.mouse.move(200,560);await sleep(900);};
  const comp=await ctx.browser.newPage({type:'window'});
  const shot=async name=>{const [l,r]=[await b.screenshot({encoding:'base64'}),await p.screenshot({encoding:'base64'})];await comp.setViewport({width:W,height:H});
    await comp.setContent(`<style>body{margin:0;display:flex;background:#121316}img{display:block;height:${H}px}img+img{width:${PANEL-1}px;border-left:1px solid #383d4e}</style><img src="data:image/png;base64,${l}"><img src="data:image/png;base64,${r}">`);await comp.screenshot({path:`${out}/${name}.png`});console.log(name);};
  await sleep(4000); await explain(); await head('See why a move was a mistake','A side panel for your finished games on Lichess.'); await shot('screenshot-1-explanation-1280x800');
  const tile=async(name,w,h,html)=>{await comp.setViewport({width:w,height:h});await comp.setContent(`<style>${FONT} *{box-sizing:border-box}body{margin:0;width:${w}px;height:${h}px;overflow:hidden;background:#121316;color:#fbfaf7;font-family:Inter;position:relative}h1{margin:0;letter-spacing:-.03em;font-weight:650}p{margin:0;color:#a2a3ab;letter-spacing:-.01em}</style>${html}`);await comp.evaluate(()=>document.fonts.ready);await sleep(150);await comp.screenshot({path:`${out}/${name}.png`});console.log(name);};
  const boardEl=await b.$('.cg-wrap'), bi=await boardEl.screenshot({encoding:'base64'}), pi=await p.screenshot({encoding:'base64',clip:{x:0,y:0,width:400,height:300}}), pf=await p.screenshot({encoding:'base64',clip:{x:0,y:0,width:400,height:400}});
  const pic=(b64,l,t,w,h,x='')=>`<img src="data:image/png;base64,${b64}" style="position:absolute;left:${l}px;top:${t}px;width:${w}px;height:${h}px;${x}">`, PB='border:1px solid #383d4e;border-radius:10px;';
  const FADE='-webkit-mask-image:linear-gradient(#000 78%,transparent);';
  await tile('promo-marquee-1400x560',1400,560,`<div style="position:absolute;left:56px;top:150px;width:330px"><div style="width:84px;height:84px">${logo.replace('<svg','<svg width="84" height="84"')}</div><h1 style="font-size:60px;margin-top:22px">Second</h1><p style="font-size:24px;line-height:1.4;margin-top:10px">Explains your finished Lichess games in plain English.</p></div>${pic(bi,404,48,464,464)}${pic(pf,884,48,464,464,PB)}`);
  await tile('social-preview-1280x640',1280,640,`<div style="position:absolute;left:48px;top:32px;display:flex;gap:20px;align-items:center">${logo.replace('<svg','<svg width="72" height="72"')}<h1 style="font-size:52px">Second</h1><p style="font-size:26px;margin:10px 0 0 16px">Explains your finished Lichess games in plain English.</p></div>${pic(bi,48,128,480,480)}${pic(pi,544,128,640,480,FADE)}`);
  await tile('promo-small-440x280',440,280,`<div style="position:absolute;left:32px;top:62px;display:flex;gap:18px;align-items:center">${logo.replace('<svg','<svg width="76" height="76"')}<h1 style="font-size:52px">Second</h1></div><p style="position:absolute;left:32px;top:166px;width:370px;font-size:22px;line-height:1.35">Explains your finished Lichess games in plain English.</p>`);
  await b.goto('https://lichess.org/analysis/legal'); await sleep(1800); await explain(); await head('See why a good move works','Stockfish finds the line. A local model puts it into words.'); await shot('screenshot-2-tactics-1280x800');
  await b.goto('https://lichess.org/analysis/caro'); await sleep(2500); await explain();
  await p.$eval('#btn-copy-menu',e=>e.click()); await sleep(400); await head('Copy it into a study','As plain text, a Lichess study comment or a Discord card.'); await shot('screenshot-4-share-export-1280x800'); await p.keyboard.press('Escape');
  await p.$eval('#btn-settings-open',e=>e.click()); await sleep(600); await head('Runs on your computer','No account, no API key, no tracking. Works after one download.'); await shot('screenshot-5-settings-1280x800'); await p.keyboard.press('Escape');
  await b.goto('https://lichess.org/live0001'); await p.waitForFunction(()=>/Locked/.test(document.querySelector('#status-indicator').textContent),{polling:100,timeout:9000}); await sleep(700); await head('Off during live games','It also stays off in puzzles and on pages it cannot verify.'); await shot('screenshot-3-fair-play-lock-1280x800');
}catch(e){console.log('FAILED',e.stack,side?await side.evaluate(()=>document.body.innerText.slice(0,400)).catch(()=>''):'');process.exitCode=1;}finally{await ctx.browser.close();}
