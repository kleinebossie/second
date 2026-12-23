// Local stand-in for a Lichess page. Same DOM contract content.js reads; no Lichess server or branding.
import fs from 'fs'; import {Chess} from 'chess.js';
const cg=f=>fs.readFileSync(new URL('./node_modules/chessground/'+f,import.meta.url),'utf8');
export const OPERA='e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#'.split(' ');
export function html({moves=OPERA,ply=18,white='Paul Morphy',black='Duke Karl / Count Isouard',live=false,orientation='white',board=640,start,variant='standard'}={}){
  const c=start?new Chess(start):new Chess(),pos=[{fen:c.fen()}]; for(const m of moves){const r=c.move(m);pos.push({fen:c.fen(),last:[r.from,r.to],check:c.inCheck()?(c.turn()==='w'?'white':'black'):false});}
  const mv=moves.map((m,i)=>(i%2?'':`<index>${i/2+1}</index>`)+`<move class="mainline" data-ply="${i+1}" p="${'ab'.repeat(i+1)}"><san>${m}</san></move>`).join('');
  return `<!doctype html><meta charset=utf8><title>Analysis board</title><style>${cg('assets/chessground.base.css')}${cg('assets/chessground.brown.css')}${cg('assets/chessground.cburnett.css')}
  *{box-sizing:border-box}body{margin:0;background:#161512;color:#bababa;font:15px 'Noto Sans',system-ui,sans-serif}
  #stage{display:flex;gap:18px;align-items:flex-start;justify-content:center;padding:28px;height:100vh}
  .main-board{width:${board}px;height:${board}px}.cg-wrap{width:100%;height:100%}
  .cg-wrap coords{text-transform:none!important}.cg-wrap coords coord{text-transform:none!important;font-weight:700;opacity:.9}.side{width:290px}.game__meta{padding:12px 14px;background:#262421;border-radius:6px;margin-bottom:12px;line-height:1.6;font-size:14px}
  .analyse__moves,.rm6{background:#262421;border-radius:6px;overflow:hidden}.tview2{display:grid;grid-template-columns:44px 1fr 1fr}
  index{background:#302e2c;color:#7a7876;text-align:center;padding:6px 0}move{padding:6px 10px;cursor:pointer}move.active{background:#3a5a7a;color:#fff}</style>
  <div id=stage><div class="main-board"><div class="cg-wrap"></div></div><div class=side><div class=game__meta><div><span class="user-link white">${white}</span></div><div><span class="user-link black">${black}</span></div></div>
  <div class="analyse__moves"><div class="tview2 tview2-column">${mv}</div></div><div class="analyse__fen"><input class="copyable" readonly hidden></div></div></div>
  <script type=module>${cg('dist/chessground.min.js').replace(/export\s*\{([^}]*)\}/,(m,g)=>{const a=g.split(',').map(x=>x.trim().split(/\s+as\s+/)).find(x=>(x[1]||x[0])==='Chessground');return 'globalThis.Chessground='+a[0];})}</script><script type=module>
  const pos=${JSON.stringify(pos)};let ply=${ply};const on={};const g=Chessground(document.querySelector('.cg-wrap'),{fen:pos[ply].fen,orientation:'${orientation}',coordinates:true,viewOnly:true,animation:{duration:220},drawable:{enabled:false,visible:false}});
  function go(p){ply=Math.max(0,Math.min(pos.length-1,p));const x=pos[ply];g.set({fen:x.fen,lastMove:x.last,check:x.check,turnColor:x.fen.split(' ')[1]==='w'?'white':'black'});document.querySelectorAll('move').forEach(e=>e.classList.toggle('active',+e.dataset.ply===ply));document.querySelector('.copyable').value=x.fen;(on['analysis.change']||[]).forEach(f=>f(x.fen,'ab'.repeat(ply)));(on.ply||[]).forEach(f=>f(ply));}
  window.go=go;window.lichess={events:{on:(n,f)=>(on[n]??=[]).push(f),off(){}},analysis:{data:()=>({game:{initialFen:pos[0].fen,variant:{key:'${variant}'}}}),navigate:{prev:()=>go(ply-1),next:()=>go(ply+1),first:()=>go(0),last:()=>go(pos.length-1)}}};
  document.querySelectorAll('move').forEach(e=>e.onclick=()=>go(+e.dataset.ply));addEventListener('keydown',e=>{if(e.key==='ArrowLeft')go(ply-1);if(e.key==='ArrowRight')go(ply+1)});go(ply);</script>`;
}
// routes: {'/analysis': opts, '/abcd1234': {live:true,...}}; every lichess.org request from this page is answered locally.
export async function serve(page,routes={'/analysis':{}}){
  await page.setRequestInterception(true);
  page.on('request',r=>{const u=new URL(r.url()); if(!/(^|\.)lichess\.org$/.test(u.hostname)) return r.continue();
    if(u.pathname.startsWith('/game/export/')){const o=routes['/'+u.pathname.split('/')[3]]||{};return r.respond({status:200,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:JSON.stringify({id:u.pathname.split('/')[3],status:o.live?'started':'mate',winner:o.live?undefined:'white',variant:'standard',moves:(o.moves||OPERA).join(' '),players:{white:{user:{name:'White'}},black:{user:{name:'Black'}}}})});}
    if(u.pathname.startsWith('/api/')) return r.respond({status:404,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:'{"error":"No cloud evaluation available"}'});
    const o=routes[u.pathname]; return o?r.respond({status:200,contentType:'text/html',body:html(o)}):r.respond({status:404,body:''});});
}
