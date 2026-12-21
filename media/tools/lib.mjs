import puppeteer from 'puppeteer';
import {serve} from './fixture.mjs';
export {serve};
export const EXT=process.env.EXT||'/home/joebos/programming/Second/extension/dist';
export async function launch({profile,headless=true,w=1280,h=900,panelW=400,scale=1}){
  const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless,userDataDir:profile,enableExtensions:[EXT],protocolTimeout:600000,
    args:['--no-first-run','--window-size=1400,1000','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-background-timer-throttling','--enable-unsafe-webgpu','--force-dark-mode']});
  const sw=await browser.waitForTarget(t=>t.type()==='service_worker'&&t.url().includes('background'),{timeout:20000});
  const id=new URL(sw.url()).host;
  const board=await browser.newPage(); await board.setViewport({width:w,height:h,deviceScaleFactor:scale});
  return {browser,id,board};
}
// Side panel runs in its own page; tabs.query is pointed at the Lichess tab, everything else is the shipped code.
export async function openPanel(ctx,{w=400,h=900,scale=1,pre}={}){
  const {browser,id,board}=ctx; const s=await browser.target().createCDPSession(); const {targetId}=await s.send('Target.createTarget',{url:'about:blank',newWindow:true}); const tg=await browser.waitForTarget(x=>x._targetId===targetId); const p=await tg.page(); await p.setViewport({width:w,height:h,deviceScaleFactor:scale});
  await p.evaluateOnNewDocument(()=>{ if(!globalThis.chrome?.tabs) return; const q=chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query=(o,cb)=>{const r=q({url:'https://lichess.org/*'}); if(cb){r.then(cb);return;} return r;};});
  const logs=[]; p.on('console',m=>logs.push(m.type()+': '+m.text())); p.on('pageerror',e=>logs.push('PAGEERROR '+e.message));
  await serve(p,ctx.routes||{}).catch(()=>{});
  if(pre) await pre(p);
  await p.goto(`chrome-extension://${id}/sidepanel.html`); return {p,logs};
}
export const txt=(p,s)=>p.$eval(s,e=>e.textContent.trim());
export const sleep=ms=>new Promise(r=>setTimeout(r,ms));
