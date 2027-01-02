// Local stand-ins for a Lichess and a chess.com page. Same contract as the page scripts read; no server or branding of either site.
import fs from 'fs'; import {Chess} from 'chess.js';
const cg=f=>fs.readFileSync(new URL('./node_modules/chessground/'+f,import.meta.url),'utf8');
export const OPERA='e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#'.split(' ');
export function html({moves=OPERA,ply=18,white='Paul Morphy',black='Duke Karl / Count Isouard',live=false,playing=false,orientation='white',board=640,start,variant='standard',positions,round=false}={}){
  // chess.js does not know Chess960, so such a page brings its own positions
  const c=start?new Chess(start):new Chess(),pos=positions||[{fen:c.fen()}]; for(const m of positions?[]:moves){const r=c.move(m);pos.push({fen:c.fen(),last:[r.from,r.to],check:c.inCheck()?(c.turn()==='w'?'white':'black'):false});}
  const mv=moves.map((m,i)=>(i%2?'':`<index>${i/2+1}</index>`)+`<move class="mainline" data-ply="${i+1}" p="${'ab'.repeat(i+1)}"><san>${m}</san></move>`).join('');
  // The page of a game that just ended: scrambled tags, no analysis board, and only Lichess's own keys and mouse-down to move
  const roundMoves=moves.map((m,i)=>(i%2?'':`<UkxZ>${i/2+1}</UkxZ>`)+`<aux8>${m}</aux8>`).join('');
  return `<!doctype html><meta charset=utf8><title>Analysis board</title><style>${cg('assets/chessground.base.css')}${cg('assets/chessground.brown.css')}${cg('assets/chessground.cburnett.css')}
  *{box-sizing:border-box}body{margin:0;background:#161512;color:#bababa;font:15px 'Noto Sans',system-ui,sans-serif}
  #stage{display:flex;gap:18px;align-items:flex-start;justify-content:center;padding:28px;height:100vh}
  .main-board{width:${board}px;height:${board}px}.cg-wrap{width:100%;height:100%}
  .cg-wrap coords{text-transform:none!important}.cg-wrap coords coord{text-transform:none!important;font-weight:700;opacity:.9}.side{width:290px}.game__meta{padding:12px 14px;background:#262421;border-radius:6px;margin-bottom:12px;line-height:1.6;font-size:14px}
  .analyse__moves,.rm6{background:#262421;border-radius:6px;overflow:hidden}.tview2{display:grid;grid-template-columns:44px 1fr 1fr}
  index{background:#302e2c;color:#7a7876;text-align:center;padding:6px 0}move{padding:6px 10px;cursor:pointer}move.active{background:#3a5a7a;color:#fff}</style>
  ${playing?'<body class="playing"><div class="round__app"></div>':''}<div id=stage><div class="main-board"><div class="cg-wrap"></div></div><div class=side><div class=game__meta><div><span class="user-link white">${white}</span></div><div><span class="user-link black">${black}</span></div></div>
  ${round?`<div class="round__app"><r7lV><DV2X>${roundMoves}</DV2X><div class="result-wrap"><p class="status">Checkmate</p></div></r7lV></div>`:`<div class="analyse__moves"><div class="tview2 tview2-column">${mv}</div></div>`}<div class="analyse__fen"><input class="copyable" readonly hidden></div></div></div>
  <script type=module>${cg('dist/chessground.min.js').replace(/export\s*\{([^}]*)\}/,(m,g)=>{const a=g.split(',').map(x=>x.trim().split(/\s+as\s+/)).find(x=>(x[1]||x[0])==='Chessground');return 'globalThis.Chessground='+a[0];})}</script><script type=module>
  const pos=${JSON.stringify(pos)};let ply=${ply};const on={};const g=Chessground(document.querySelector('.cg-wrap'),{fen:pos[ply].fen,orientation:'${orientation}',coordinates:true,viewOnly:true,animation:{duration:220},drawable:{enabled:false,visible:false}});
  function go(p){ply=Math.max(0,Math.min(pos.length-1,p));const x=pos[ply];g.set({fen:x.fen,lastMove:x.last,check:x.check,turnColor:x.fen.split(' ')[1]==='w'?'white':'black'});document.querySelectorAll('move').forEach(e=>e.classList.toggle('active',+e.dataset.ply===ply));document.querySelector('.copyable').value=x.fen;(on['analysis.change']||[]).forEach(f=>f(x.fen,'ab'.repeat(ply)));(on.ply||[]).forEach(f=>f(ply));}
  // The user tries another move: Lichess adds it to the tree as a side line
  window.playSideLine=(san,fen,from,to)=>{const path='ab'.repeat(ply)+'zz';document.querySelector('.tview2 interrupt')?.remove();document.querySelectorAll('move').forEach(e=>e.classList.remove('active'));
    document.querySelector('.tview2').insertAdjacentHTML('beforeend','<interrupt><lines><line><move class="active" p="'+path+'"><san>'+san+'</san></move></line></lines></interrupt>');g.set({fen,lastMove:[from,to],turnColor:fen.split(' ')[1]==='w'?'white':'black'});document.querySelector('.copyable').value=fen;(on['analysis.change']||[]).forEach(f=>f(fen,path));};
  window.squareAt=(x,y)=>g.getKeyAtDomPos([x,y]);window.setLayout=({orientation='white',size=640})=>{document.querySelector('.main-board').style.cssText='width:'+size+'px;height:'+size+'px';g.set({orientation});dispatchEvent(new Event('resize'));g.redrawAll();};
  window.go=go;window.lichess={events:{on:(n,f)=>(on[n]??=[]).push(f),off(){}},analysis:${round}?undefined:{data:()=>({game:{initialFen:pos[0].fen,variant:{key:'${variant}'}}}),navigate:{prev:()=>go(ply-1),next:()=>go(ply+1),first:()=>go(0),last:()=>go(pos.length-1)}}};
  // Lichess's analysis board listens to pointerup, its game page to mousedown, and neither to click
  document.querySelectorAll('move').forEach(e=>e.addEventListener('pointerup',()=>go(+e.dataset.ply)));document.querySelectorAll('aux8').forEach((e,i)=>e.addEventListener('mousedown',()=>go(i+1)));
  addEventListener('keydown',e=>{const to={ArrowLeft:ply-1,ArrowRight:ply+1,ArrowUp:0,ArrowDown:pos.length-1}[e.key];if(to!==undefined)go(to);});go(ply);</script>`;
}
// chess.com's compact move format: two characters per move, from and to square. Enough for games without promotions.
const tcn=moves=>{const A='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?',sq=s=>A[s.charCodeAt(0)-97+8*(s[1]-1)],c=new Chess();return moves.map(m=>{const r=c.move(m);return sq(r.from)+sq(r.to);}).join('');};
/** A page with chess.com's <wc-chess-board> and the parts of its .game object that chesscomBridge.ts uses. */
export function chesscomHtml({moves=OPERA,ply=18,live=false,mode='analysis'}={}){
  const c=new Chess(),start=c.fen(),nodes=moves.map((san,move)=>{const beforeFen=c.fen();c.move(san);return {san,beforeFen,fen:c.fen(),ids:{line:0,move}};});
  return `<!doctype html><meta charset=utf8><title>Chess board</title><style>body{margin:0;background:#302e2b}wc-chess-board{display:block;position:relative;width:640px;height:640px;margin:28px}
  .squares{position:absolute;inset:0;background:repeating-conic-gradient(#739552 0 25%,#ebecd0 0 50%) 0 0/25% 25%}.outside .squares{inset:0 -16px 8px 24px}.board-webgl-2d{box-sizing:border-box;padding-left:13px}.board-webgl-2d .squares{inset:0 -13px 0 13px}canvas{display:block;position:static}.piece,.cell{position:absolute;left:0;top:0;width:12.5%;height:12.5%}.piece{background:#555;border-radius:50%;transition:transform .18s}</style><wc-chess-board class="board"><div class="squares"></div></wc-chess-board>
  <script>const nodes=${JSON.stringify(nodes)},on=new Set();let ply=${ply},isFlipped=false;
  const host=document.querySelector('wc-chess-board'),squares=host.firstChild,place=sq=>{const x=sq.charCodeAt(0)-97,y=sq[1]-1;return 'translate('+(isFlipped?7-x:x)*100+'%,'+(isFlipped?y:7-y)*100+'%)';};
  const draw=()=>{const old=[...squares.querySelectorAll('.piece')],now=[];(nodes[ply-1]?.fen??'${start}').split(' ')[0].split('/').forEach((row,r)=>{let f=0;for(const c of row){if(+c){f+=+c;continue;}now.push([(c<'a'?'w':'b')+c.toLowerCase(),f+1,8-r]);f++;}});
    if(host.querySelector('canvas'))now.length=0;
    now.forEach(([name,f,r],i)=>{const el=old[i]??squares.appendChild(document.createElement('div'));el.className='piece '+name+' square-'+f+r;el.style.transform=place('abcdefgh'[f-1]+r);});old.slice(now.length).forEach(e=>e.remove());
    squares.querySelectorAll('.cell').forEach(e=>e.style.transform=place(e.dataset.square));};
  for(const f of 'abcdefgh')for(let r=1;r<9;r++){const e=squares.appendChild(document.createElement('div'));e.className='cell';e.dataset.square=f+r;}
  /** Changes the board like the settings of chess.com do. hasClass: the board says with a class that it is turned. */
  // The marks of chess.com: addOne returns the key. A mark stays on the board at every position, or with window.keepsMarks each position has its own
  const marks={},markings=()=>marks[window.keepsMarks?ply:0]??={arrow:{},customItem:{},effect:{},square:{}};
  const giveMarks=()=>{host.game.getMarkings=()=>structuredClone(markings());host.game.markings={addOne:({type,data})=>{const group=type==='highlight'?'square':type,key=data.square??data.from+data.to;markings()[group][key]={markingType:group,key,...data};on.forEach(f=>f());return type+'|'+key;},removeOne:id=>{const [type,key]=id.split('|');delete markings()[type==='highlight'?'square':type][key];on.forEach(f=>f());}};};
  /** hasCanvas: the board is one picture, without elements for the pieces, and it gets its size a moment late. */
  window.setLayout=({flipped=false,hasClass=true,outside=false,size=640,hasCanvas=false})=>{host.classList.toggle('board-webgl-2d',hasCanvas);if(hasCanvas&&!host.querySelector('canvas'))host.prepend(document.createElement('canvas'));if(!hasCanvas)host.querySelector('canvas')?.remove();if(hasCanvas)giveMarks();setTimeout(()=>{const c=host.querySelector('canvas');if(c)c.style.width=c.style.height=size+'px';},120);isFlipped=flipped;host.classList.toggle('flipped',flipped&&hasClass);host.classList.toggle('outside',outside);host.style.width=host.style.height=size+'px';draw();on.forEach(f=>f());};
  window.squareAt=(x,y)=>[...squares.querySelectorAll('.cell')].find(e=>{const b=e.getBoundingClientRect();return x>=b.left&&x<b.right&&y>=b.top&&y<b.bottom;})?.dataset.square;
  const go=p=>{ply=Math.max(0,Math.min(nodes.length,p));draw();on.forEach(f=>f());};window.go=go;draw();
  host.game={getMode:()=>({name:'${live?'playing':mode}'}),getVariant:()=>'chess',getOptions:()=>({flipped:isFlipped}),getFEN:()=>nodes[ply-1]?.fen??'${start}',getHeaders:()=>({White:'White',Black:'Black'}),getRawLines:()=>[nodes],getCurrentFullLine:()=>nodes.slice(0,ply),getSelectedNode:()=>nodes[ply-1]??null,isGameOver:()=>${!live},moveBackward:()=>go(ply-1),moveForward:()=>go(ply+1),selectNode:(line,move)=>go(move+1),selectLineStart:()=>go(0),on:(e,f)=>on.add(f),off:(e,f)=>on.delete(f)};</script>`;
}
/** Hosts that answer() stands in for. */
export const isLocalHost=host=>/(^|\.)lichess\.org$/.test(host)||host==='www.chess.com';
// routes: {'/analysis': opts, '/abcd1234': {live:true,...}} on lichess.org, and full addresses for chess.com. Every request to these sites is answered locally with what this returns.
export function answer(u,routes){
  const json=(status,body)=>({status,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:JSON.stringify(body)});
  if(u.hostname==='www.chess.com'){
    const api=u.pathname.match(/^\/callback\/(live|daily)\/game\/(\d+)$/),o=routes[api?`${u.origin}/game/${api[1]}/${api[2]}`:u.origin+u.pathname];
    if(!o) return api?json(404,{}):{status:404,body:''};
    return api?json(200,{game:{id:+api[2],isFinished:!o.live,type:'chess',moveList:tcn(o.moves||OPERA),gameEndReason:o.live?'':'checkmated',pgnHeaders:{White:'White',Black:'Black',Result:o.live?'*':'1-0'}}}):{status:200,contentType:'text/html',body:chesscomHtml(o)};
  }
  if(u.pathname.startsWith('/game/export/')){const id=u.pathname.split('/')[3],o=routes['/'+id]||{};return json(200,{id,status:o.live?'started':'mate',winner:o.live?undefined:'white',variant:'standard',moves:(o.moves||OPERA).join(' '),players:{white:{user:{name:'White'}},black:{user:{name:'Black'}}}});}
  if(u.pathname.startsWith('/api/')) return json(404,{error:'No cloud evaluation available'});
  const o=routes[u.pathname]; return o?{status:200,contentType:'text/html',body:html(o)}:{status:404,body:''};
}
export async function serve(page,routes={'/analysis':{}}){
  await page.setRequestInterception(true);
  page.on('request',r=>{const u=new URL(r.url()); return isLocalHost(u.hostname)?r.respond(answer(u,routes)):r.continue();});
}
