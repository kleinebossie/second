import puppeteer from 'puppeteer';
import {serve} from './fixture.mjs';
export {serve};
export const EXT=process.env.EXT;
export async function launch({profile,headless=true,w=1280,h=900,panelW=400,scale=1}){
  const browser=await puppeteer.launch({...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'}),headless,userDataDir:profile,enableExtensions:[EXT],protocolTimeout:600000,
    args:['--no-first-run','--window-size=1400,1000','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-background-timer-throttling','--enable-unsafe-webgpu','--force-dark-mode']});
  const sw=await browser.waitForTarget(t=>t.type()==='service_worker'&&t.url().includes('background'),{timeout:20000});
  const id=new URL(sw.url()).host;
  const board=await browser.newPage(); await board.setViewport({width:w,height:h,deviceScaleFactor:scale});
  return {browser,id,board};
}
// Side panel runs in its own window; tabs.query and windows.getCurrent are pointed at the board tab, everything else is the shipped code.
// On Windows the panel ignores tabs from other windows, so it must see the board's window as its own.
export async function openPanel(ctx,{w=400,h=900,scale=1,pre}={}){
  const {browser,id,board}=ctx; const p=await browser.newPage({type:'window'}); await p.setViewport({width:w,height:h,deviceScaleFactor:scale});
  await p.evaluateOnNewDocument(()=>{ if(!globalThis.chrome?.tabs) return; const q=chrome.tabs.query.bind(chrome.tabs),sites=['https://lichess.org/*','https://www.chess.com/*'].filter(s=>chrome.runtime.getManifest().host_permissions.includes(s));
    chrome.tabs.query=(o,cb)=>{const r=q({url:sites}); if(cb){r.then(cb);return;} return r;};
    chrome.windows.getCurrent=(...a)=>{const cb=a.find(x=>typeof x==='function'),r=q({url:sites}).then(([t])=>chrome.windows.get(t.windowId)); if(cb){r.then(cb);return;} return r;};});
  const logs=[]; p.on('console',m=>logs.push(m.type()+': '+m.text())); p.on('pageerror',e=>logs.push('PAGEERROR '+e.message));
  await serve(p,ctx.routes||{}).catch(()=>{});
  if(pre) await pre(p);
  await p.goto(`chrome-extension://${id}/sidepanel.html`); return {p,logs};
}
export const txt=(p,s)=>p.$eval(s,e=>e.textContent.trim());
export const sleep=ms=>new Promise(r=>setTimeout(r,ms));
