// Drives the installed Firefox over Marionette, its built-in remote protocol. Puppeteer cannot open moz-extension: pages or the sidebar.
import fs from 'fs'; import os from 'os'; import path from 'path'; import net from 'net'; import http from 'http'; import https from 'https';
import {execFileSync,spawn} from 'child_process';
import {answer,isLocalHost} from './fixture.mjs'; import {sleep} from './lib.mjs'; export {sleep};

// Answers https://lichess.org and https://www.chess.com from the fixture with a throwaway certificate. Every other host is refused, unless `online` is set.
async function siteProxy(dir,routes,online){
  const [key,cert]=['key.pem','cert.pem'].map(f=>path.join(dir,f));
  execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-days','2','-subj','/CN=lichess.org','-addext','subjectAltName=DNS:lichess.org,DNS:www.chess.com','-keyout',key,'-out',cert],{stdio:'ignore'});
  const site=https.createServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert)},(q,s)=>{const r=answer(new URL(q.url,'https://'+q.headers.host),routes());s.writeHead(r.status,{'content-type':r.contentType||'text/plain',...r.headers}).end(r.body);});
  const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r(s.address().port)));
  const sitePort=await listen(site),open=new Set();
  const proxy=http.createServer((q,s)=>s.writeHead(502).end()).on('connect',(q,c,head)=>{
    const [host,port]=q.url.split(':'),local=isLocalHost(host); c.on('error',()=>{});
    if(!local&&!online) return c.end('HTTP/1.1 502 Blocked\r\n\r\n');
    const up=net.connect(local?sitePort:+port,local?'127.0.0.1':host,()=>{c.write('HTTP/1.1 200 OK\r\n\r\n');up.write(head);up.pipe(c);c.pipe(up);});
    up.on('error',()=>c.destroy()); for(const x of [up,c]){open.add(x);x.on('close',()=>open.delete(x));}});
  const port=await listen(proxy); return {port,close(){for(const x of open)x.destroy();proxy.close();site.close();}};
}

async function marionette(port){
  const s=net.connect(port,'127.0.0.1'); let buf=Buffer.alloc(0),id=0; const waiting=new Map(); let hello; const ready=new Promise(r=>{hello=r;});
  s.on('data',d=>{buf=Buffer.concat([buf,d]);for(;;){const i=buf.indexOf(58);if(i<0)return;const n=+buf.subarray(0,i);if(buf.length<i+1+n)return;const m=JSON.parse(buf.subarray(i+1,i+1+n));buf=buf.subarray(i+1+n);
    if(!Array.isArray(m)){hello();continue;}const w=waiting.get(m[1]);waiting.delete(m[1]);if(m[2])w?.reject(new Error(`${m[2].error}: ${m[2].message}`));else w?.resolve(m[3]);}});
  s.on('error',()=>{}); s.on('close',()=>{for(const w of waiting.values())w.reject(new Error('Firefox closed the connection'));waiting.clear();});
  await ready; return {send:(name,params={})=>new Promise((resolve,reject)=>{waiting.set(++id,{resolve,reject});const m=JSON.stringify([0,id,name,params]);s.write(`${Buffer.byteLength(m)}:${m}`);}),close:()=>s.destroy()};
}

export async function launchFirefox({ext,id,profile,headless=true,online=false,prefs={}}){
  const own=!profile; profile??=fs.mkdtempSync(path.join(os.tmpdir(),'second-firefox-')); fs.mkdirSync(profile,{recursive:true});
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'second-proxy-')); const ctx={routes:{},profile};
  const proxy=await siteProxy(temp,()=>ctx.routes,online);
  const uuid='5ec0d000-0000-4000-8000-000000000000'; // fixed, so a reused profile finds its model again
  fs.rmSync(path.join(profile,'MarionetteActivePort'),{force:true});
  fs.writeFileSync(path.join(profile,'user.js'),Object.entries({'marionette.port':0,'extensions.webextensions.uuids':JSON.stringify({[id]:uuid}),'network.proxy.type':1,'network.proxy.ssl':'127.0.0.1','network.proxy.ssl_port':proxy.port,'network.proxy.http':'127.0.0.1','network.proxy.http_port':proxy.port,
    'browser.shell.checkDefaultBrowser':false,'browser.aboutwelcome.enabled':false,'browser.startup.page':0,'datareporting.policy.dataSubmissionEnabled':false,'termsofuse.bypassNotification':true,'app.update.disabledForTesting':true,'browser.sessionstore.resume_from_crash':false,'extensions.sidebar-button.shown':true,...prefs}).map(([k,v])=>`user_pref(${JSON.stringify(k)},${JSON.stringify(v)});`).join('\n'));
  const ff=spawn(process.env.FIREFOX_PATH||'firefox',['--marionette','--no-remote','--profile',profile,...(headless?['--headless']:[])],{stdio:process.env.DEBUG?'inherit':'ignore',env:{...process.env,MOZ_CRASHREPORTER_DISABLE:'1',MOZ_REMOTE_ALLOW_SYSTEM_ACCESS:'1'}});
  const exited=new Promise(r=>{ff.on('exit',r);ff.on('error',r);}); let m;
  ctx.close=async()=>{await Promise.race([m?.send('Marionette:Quit',{flags:['eForceQuit']}).catch(()=>{}),sleep(5000)]);await Promise.race([exited,sleep(5000)]);if(ff.exitCode===null)ff.kill('SIGKILL');await exited;m?.close();proxy.close();for(const d of [temp,...(own?[profile]:[])])fs.rmSync(d,{recursive:true,force:true,maxRetries:10,retryDelay:100});};
  try{
    const portFile=path.join(profile,'MarionetteActivePort'); for(let i=0;!fs.existsSync(portFile)||!fs.readFileSync(portFile,'utf8');i++){if(i>300||ff.exitCode!==null)throw new Error('Firefox did not start');await sleep(100);}
    m=await marionette(+fs.readFileSync(portFile,'utf8')); await m.send('WebDriver:NewSession',{acceptInsecureCerts:true,timeouts:{script:600000,pageLoad:20000}});
    if(ext) await m.send('Addon:Install',{path:path.resolve(ext),temporary:true});
  }catch(e){await ctx.close();throw e;}
  const run=async(context,script,args)=>{await m.send('Marionette:SetContext',{value:context});
    const r=(await m.send('WebDriver:ExecuteAsyncScript',{script:`const done=arguments[arguments.length-1];Promise.resolve().then(()=>{${script}}).then(v=>done({v}),e=>done({e:String(e&&e.message||e)}));`,args})).value; if(r.e!==undefined)throw new Error(r.e); return r.v;};
  const call=(f,args)=>`return (${f})(...${JSON.stringify(args)});`;
  ctx.uuid=uuid;
  /** Runs in the browser window itself, with full privileges. */
  ctx.chrome=(f,...args)=>run('chrome',call(f,args),[]);
  /** Runs in the current tab. Page globals are on window.wrappedJSObject. */
  ctx.tab=(f,...args)=>run('content',call(f,args),[]);
  /** Runs in the real sidebar panel, like ctx.tab. */
  ctx.panel=(f,...args)=>run('chrome',`const b=SidebarController.browser.contentDocument.getElementById('webext-panels-browser');
    if(!b?.browsingContext?.currentWindowGlobal||!b.currentURI.spec.startsWith('moz-extension:'))throw new Error('the sidebar is not open');
    return b.browsingContext.currentWindowGlobal.getActor('MarionetteCommands').executeScript(arguments[0],[],{timeout:600000,async:true,sandboxName:'default',newSandbox:false}).then(r=>{if(r.e!==undefined)throw new Error(r.e);return r.v;});`,
    [`const done=arguments[arguments.length-1];Promise.resolve().then(()=>{${call(f,args)}}).then(v=>done({v}),e=>done({e:String(e&&e.message||e)}));`]);
  /** Script errors and blocked scripts on the add-on's own pages. */
  ctx.panelErrors=()=>ctx.chrome(uuid=>Services.console.getMessageArray().filter(m=>m instanceof Ci.nsIScriptError&&!(m.flags&Ci.nsIScriptError.warningFlag)&&String(m.message).includes(uuid)
    // Firefox logs this when a page closes while a reply is on its way. Nothing is lost.
    &&!String(m.message).includes('Promise resolved while context is inactive')).map(m=>m.message),uuid);
  ctx.goto=async url=>{await m.send('Marionette:SetContext',{value:'content'});await m.send('WebDriver:Navigate',{url});};
  return ctx;
}
