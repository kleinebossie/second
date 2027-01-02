// The lock and engine checks that check.mjs (Chrome) and check-firefox.mjs run on the built extension.
import {sleep} from './lib.mjs';
import {OPERA} from './fixture.mjs';
const petrov='e4 e5 Nf3 Nf6 Nxe5 Nxe4 Qe2 Nf6 Nc6+'.split(' ');
// The Opera Game until 10. Nxb5, and then a clear blunder that every computer finds
const slip=[...OPERA.slice(0,19),...'Qe6 Bxe6 fxe6 Nc7+ Kd7'.split(' ')];
export const ROUTES={'/analysis':{ply:8,moves:petrov},'/live0001':{live:true,ply:4},'/play0001':{live:true,playing:true,ply:4},'/done0001':{ply:31},'/slip0001':{ply:24,moves:slip},'/mate0001':{ply:33},'/ended001':{ply:33,round:true},'/training':{ply:4},'/analysis/atomic':{ply:4,variant:'atomic'},'/analysis/ending':{ply:1,start:'4k3/8/8/8/8/8/4P3/4K2R w K - 0 1',moves:['Rh8+','Kd7']},'/analysis/stalemate':{ply:1,start:'7k/8/6K1/8/8/8/8/5Q2 w - - 0 1',moves:['Qf7']},'/analysis/chess960':{ply:1,variant:'chess960',moves:['O-O-O#'],positions:[{fen:'3k4/8/8/8/8/8/2R1R3/RK6 w A - 0 1'},{fen:'3k4/8/8/8/8/8/2R1R3/2KR4 b - - 1 1',last:['b1','c1'],check:'black'}]},'/analysis/chess960-king':{ply:1,variant:'chess960',moves:['Kc1'],positions:[{fen:'3k4/8/8/8/8/8/2R1R3/RK6 w A - 0 1'},{fen:'3k4/8/8/8/8/8/2R1R3/R1K5 b - - 1 1',last:['b1','c1']}]},'/':{ply:0},
  'https://www.chess.com/analysis':{ply:8,moves:petrov},'https://www.chess.com/game/live/1001':{live:true,ply:4},'https://www.chess.com/game/live/1002':{ply:31,mode:'observing'},'https://www.chess.com/fr/play/online':{live:true,ply:4,mode:'playing'},'https://www.chess.com/puzzles/rated':{ply:4}};
// Runs in the page. What is wrong with the arrows on the board: an end on another square, or an overlay that is not exactly on the squares.
const arrowErrors=()=>{const arrows=[...document.querySelectorAll('.second-overlay-arrow')],errors=arrows.length?[]:['no arrows'];
  for(const {dataset:{from,to},firstChild:path} of arrows){const {tailX,tailY,tipX,tipY}=path.dataset;for(const [square,x,y] of [[from,tailX,tailY],[to,tipX,tipY]]){const p=new DOMPoint(+x,+y).matrixTransform(path.getScreenCTM()),hit=window.squareAt(p.x,p.y);if(hit!==square)errors.push(square+' is drawn on '+hit);}}
  const a=document.querySelector('#second-board-overlay')?.getBoundingClientRect(),b=document.querySelector('.squares,cg-board').getBoundingClientRect();
  if(a)for(const side of ['left','top','right','bottom'])if(Math.abs(a[side]-b[side])>1)errors.push(side+' is '+(a[side]-b[side]).toFixed(1)+' px off');return errors;};
let failed=0;
export const step=async(name,run)=>{const t=Date.now();try{await run();console.log(`ok    ${name} (${Date.now()-t} ms)`);}catch(e){failed++;console.log(`FAIL  ${name}: ${e.message}`);}};
export const report=()=>{process.exitCode=failed?1:0;console.log(failed?`${failed} failed`:'All checks passed');};
export const waitFor=async(read,ms=20000)=>{for(const end=Date.now()+ms;;){if(await read())return;if(Date.now()>end)throw new Error(`Waiting failed: ${ms}ms exceeded`);await sleep(50);}};
/** goto(url) loads a page in the board tab. tab(f) and panel(f) run f there and in the panel. errors() lists what the panel logged. */
export async function lockAndEngineChecks({goto,tab,panel,errors}){
  const go=path=>goto('https://lichess.org'+path),chesscom=path=>goto('https://www.chess.com'+path);
  const until=(f,ms)=>waitFor(()=>panel(f),ms);
  const blunder=()=>/Blunder/.test(document.body.innerText),off=()=>/Off/.test(document.querySelector('#status-indicator').textContent),isLocked=()=>/Locked/.test(document.querySelector('#status-indicator').textContent);
  const locked=async()=>{if(!await panel(()=>document.querySelector('#btn-explain-move').disabled)) throw new Error('Explain is still enabled');if(await panel(()=>document.querySelector('#engine-intel-strip').style.display!=='none')) throw new Error('an engine result is visible');};
  const arrowsFit=async layouts=>{for(const layout of layouts){await tab(new Function(`window.setLayout(${JSON.stringify(layout)})`));
    await waitFor(async()=>!(await tab(arrowErrors)).length,2500).catch(async()=>{throw new Error(`${JSON.stringify(layout)}: ${(await tab(arrowErrors)).join(', ')}`);});}};
  await step('analysis board: Stockfish grades 4... Nf6 as a blunder',()=>until(()=>/Nf6/.test(document.body.innerText)&&/Blunder/.test(document.body.innerText)));
  await step('live game: locks',async()=>{await go('/live0001');await until(isLocked,5000);await sleep(1500);await locked();});
  await step('finished game: unlocks and grades 16. Qb8+',async()=>{await go('/done0001');await until(()=>/Qb8/.test(document.body.innerText)&&/Only move|Best/.test(document.body.innerText));});
  await step('checkmate on the board: shows it at once',async()=>{await go('/mate0001');await until(()=>document.querySelector('#eval-score-badge').textContent==='#',3000);});
  await step('puzzle: locks',async()=>{await go('/training');await until(isLocked,5000);await sleep(800);await locked();});
  await step('home page: off, and it does not mention a live game',async()=>{await go('/analysis');await until(blunder);await go('/');await until(off,5000);await locked();const t=await panel(()=>document.body.innerText);if(/live game/i.test(t)) throw new Error('the text mentions a live game');});
  await step('move to a live game without a page load: locks',async()=>{await go('/analysis');await until(blunder);await tab(()=>history.pushState({},'','/live0001'));await until(isLocked,5000);await sleep(1500);await locked();});
  await step('game with its own start position: grades 1. Rh8+',async()=>{await go('/analysis/ending');await until(()=>/1\. ?Rh8\+/.test(document.body.innerText)&&/Best|Good|Only move|Inaccuracy|Mistake|Blunder/.test(document.querySelector('#engine-intel-strip').parentElement.innerText));});
  await step('stalemate 1. Qf7: grades it without waiting for a time limit',async()=>{await go('/analysis/stalemate');await until(()=>/1\. ?Qf7/.test(document.body.innerText)&&/Blunder/.test(document.body.innerText),3500);});
  await step('Chess960 castling: explains 1. O-O-O#',async()=>{await go('/analysis/chess960');await until(()=>/1\. ?O-O-O#/.test(document.body.innerText)&&/Checkmate/.test(document.querySelector('#engine-intel-strip').parentElement.innerText));});
  await step('Chess960 king move 1. Kc1: Stockfish prefers O-O-O#',async()=>{await go('/analysis/chess960-king');await until(()=>/1\. ?Kc1/.test(document.body.innerText)&&/O-O-O#/.test(document.querySelector('#best-move-chip').innerText));});
  await step('atomic chess: off',async()=>{await go('/analysis/atomic');await until(()=>/atomic/i.test(document.body.innerText));await sleep(800);await locked();});
  await step('Lichess: arrows lie exactly on the squares of a turned or resized board',async()=>{await go('/analysis');await until(blunder);await waitFor(()=>tab(()=>!!document.querySelector('.second-overlay-arrow')),5000);await arrowsFit([{},{orientation:'black'},{orientation:'black',size:431},{size:777}]);});
  await step('chess.com analysis board: grades 4... Nf6 and draws arrows on it',async()=>{await chesscom('/analysis');await until(()=>/Nf6/.test(document.body.innerText)&&/Blunder/.test(document.body.innerText));await waitFor(()=>tab(()=>!!document.querySelector('wc-chess-board #second-board-overlay path')),5000);});
  await step('chess.com: arrows lie exactly on the squares of a turned, moved or resized board',()=>arrowsFit([{},{flipped:true},{flipped:true,hasClass:false},{flipped:true,hasClass:false,outside:true},{outside:true},{flipped:true,outside:true,size:431},{size:777}]));
  // The board of chess.com can also be one picture, and then it draws the arrows itself. `own` is an arrow of the user
  const textMoves=(name,layout,readArrows,check)=>step(name,async()=>{
    await chesscom('/analysis');await tab(new Function(`window.setLayout(${JSON.stringify(layout)})`));await until(()=>/Nf6/.test(document.body.innerText)&&/Blunder/.test(document.body.innerText));await check();
    // Both sides can play Nc6. Nxd8 comes a move later, so it gets a small board of its own
    await panel(()=>{const m=san=>`<span class="tok-move" data-move="${san}">${san}</span>`;document.querySelector('#output-text').innerHTML=`<p>After ${m('Nf6')}, White plays ${m('Nc6+')} and then ${m('Nxd8')}. Black could also play ${m('Nc6')}, and ${m('Qe7')} was best.</p>`;});
    for(const [i,want] of ['e4f6','e5c6','small c6d8','b8c6','d8e7'].entries()){
      await panel(new Function(`document.querySelectorAll('#output-text .tok-move')[${i}].dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))`));
      const small=await panel(()=>{const b=document.querySelector('.line-board'),m=document.querySelector('#output-text .is-shown');return b&&!b.hidden&&m?'small '+m.dataset.squares.replace(' ',''):'';});
      let got=small;if(!small)await waitFor(async()=>(got=await tab(readArrows))===want,1500).catch(()=>{});
      if(got!==want) throw new Error(`move ${i+1}: ${got} instead of ${want}`);if(!small)await check();
      await panel(new Function(`document.querySelectorAll('#output-text .tok-move')[${i}].dispatchEvent(new MouseEvent('mouseout',{bubbles:true}))`));}});
  await textMoves('chess.com, turned board: each move in a text points at its own piece',{flipped:true,hasClass:false,outside:true},()=>[...document.querySelectorAll('.second-overlay-arrow')].map(({dataset:{from,to}})=>from+to).join(),
    ()=>waitFor(async()=>!(await tab(arrowErrors)).length,2500));
  await textMoves('chess.com, board in one picture: draws the arrows with the board itself, and leaves those of the user',{flipped:true,hasClass:false,hasCanvas:true},()=>Object.keys(document.querySelector('wc-chess-board').game.getMarkings().arrow).filter(k=>k!=='a2a4').join(),
    async()=>{await tab(()=>{const {game}=document.querySelector('wc-chess-board');if(!game.getMarkings().arrow.a2a4)game.markings.addOne({type:'arrow',data:{from:'a2',to:'a4',color:'orange'}});});
      await waitFor(()=>tab(()=>Object.keys(document.querySelector('wc-chess-board').game.getMarkings().arrow).length>1&&!document.querySelector('.second-overlay-arrow')),2500);});
  // The user steps through the game: each move may show only its own arrows
  for(const keepsMarks of [false,true]) await step(`chess.com, stepping through a game: no arrows of earlier moves (marks ${keepsMarks?'per position':'on the whole board'})`,async()=>{
    await chesscom('/game/live/1002');await tab(new Function(`window.keepsMarks=${keepsMarks};window.setLayout({flipped:true,hasClass:false,hasCanvas:true});document.querySelector('wc-chess-board').game.markings.addOne({type:'arrow',data:{from:'a2',to:'a4',color:'orange'}})`));
    const arrows=()=>tab(()=>Object.entries(document.querySelector('wc-chess-board').game.getMarkings().arrow).filter(([,m])=>m.color!=='orange').map(([k])=>k));
    for(const ply of [6,7,8,9,10,11,12,11,10,6,12]){await tab(new Function(`window.go(${ply})`));await sleep(150);}
    for(const ply of [7,8,7]){await tab(new Function(`window.go(${ply})`));let now=[];await sleep(300);await waitFor(async()=>(now=await arrows()).length>0,8000);await sleep(700);now=await arrows();if(now.length>4) throw new Error(`${now.length} arrows at ply ${ply}: ${now}`);}
    await tab(()=>window.go(0));await sleep(900);const left=await arrows();if(left.length) throw new Error(`arrows at the start position: ${left}`);
    if(!keepsMarks&&!await tab(()=>!!document.querySelector('wc-chess-board').game.getMarkings().arrow.a2a4)) throw new Error('the arrow of the user is gone');});
  await step('chess.com live game: locks',async()=>{await chesscom('/game/live/1001');await until(isLocked,5000);await sleep(1500);await locked();});
  await step('chess.com finished game: unlocks and grades 16. Qb8+',async()=>{await chesscom('/game/live/1002');await until(()=>/Qb8/.test(document.body.innerText)&&/Only move|Best/.test(document.body.innerText));});
  await step('chess.com, move to a live game without a page load: locks',async()=>{await tab(()=>history.pushState({},'','/game/live/1001'));await until(isLocked,5000);await sleep(1500);await locked();});
  await step('chess.com puzzle: locks',async()=>{await chesscom('/puzzles/rated');await until(isLocked,5000);await sleep(800);await locked();});
  const reviewShown=()=>document.querySelector('#review-panel').style.display!=='none',reviewed=()=>/accuracy/.test(document.querySelector('#btn-review-black').textContent)&&['#btn-review-start','#review-progress'].every(id=>document.querySelector(id).style.display==='none');
  await step('game review: finds the mistakes of Black and jumps to one, on the analysis board',async()=>{await go('/slip0001');await until(reviewShown,5000);await panel(()=>document.querySelector('#btn-review-start').click());await until(reviewed,60000);
    await panel(()=>{document.querySelector('#btn-review-black').click();const more=document.querySelector('#btn-review-all');if(more.style.display!=='none'&&more.getAttribute('aria-expanded')==='false')more.click();});await until(()=>!!document.querySelector('.review-moment[data-ply="20"]'));
    await panel(()=>document.querySelector('.review-moment[data-ply="20"]').click());await waitFor(()=>tab(()=>document.querySelector('move.active')?.dataset.ply==='20'),3000);await until(()=>/10\.\.\. ?Qe6/.test(document.querySelector('#selected-move-pill').textContent));});
  await step('practice: refuses the move from the game, and accepts 10... Qb4+',async()=>{
    const says=text=>until(new Function(`return document.querySelector('#practice-message').textContent.includes(${JSON.stringify(text)})`),15000).catch(async()=>{throw new Error(`no "${text}" but "${await panel(()=>document.querySelector('#review-practice').textContent.replace(/\s+/g,' '))}"`);});
    // The first mistake can be another one, so go on to 10... Qe6
    await panel(()=>document.querySelector('#btn-review-practice').click());
    for(let i=0;i<4&&!await panel(()=>/Qe6/.test(document.querySelector('#practice-question').textContent));i++){await panel(()=>document.querySelector('#btn-practice-answer').click());await until(()=>document.querySelector('#btn-practice-next').style.display!=='none',15000);await panel(()=>document.querySelector('#btn-practice-next').click());}
    // The page reports a position a moment after the board shows it
    const atQuestion=()=>until(()=>/10\. ?Nxb5/.test(document.querySelector('#selected-move-pill').textContent),3000);
    await atQuestion();
    if(await panel(()=>document.querySelector('.reading-room').offsetHeight>0)) throw new Error('the panel shows the best move');
    await tab(()=>window.go(20));await says('was the game move');
    await panel(()=>document.querySelector('#btn-practice-retry').click());await atQuestion();
    await tab(()=>window.playSideLine('Qb4+','rn2kb1r/p4ppp/2p2n2/1N2p1B1/1qB1P3/1Q6/PPP2PPP/R3K2R w KQkq - 1 11','e7','b4'));await says('10... Qb4+ is');await until(()=>document.querySelector('#btn-practice-next').style.display!=='none',5000);
    await panel(()=>document.querySelector('#btn-practice-end').click());await until(()=>document.querySelector('.reading-room').offsetHeight>0,2000);});
  await step('game review: jumps back and forth on the page of a game that just ended',async()=>{await go('/ended001');await until(reviewShown,5000);await panel(()=>document.querySelector('#btn-review-start').click());await until(reviewed,60000);await panel(()=>{document.querySelector('#btn-review-black').click();const more=document.querySelector('#btn-review-all');if(more.style.display!=='none'&&more.getAttribute('aria-expanded')==='false')more.click();});
    // The last mistake in the list, as which moves are in it depends a little on the speed of the computer
    const last=await panel(()=>{const m=[...document.querySelectorAll('.review-moment')].pop();return m&&{ply:m.dataset.ply,move:/\d+\.(?:\.\.)? ?[\w+#=-]+/.exec(m.textContent)[0].replace(/\s/g,'')};});
    if(!last) throw new Error('the review lists no mistakes of Black');
    // Faster than the page reports where it is
    await panel(new Function(`const moment='.review-moment[data-ply="${last.ply}"]',click=s=>document.querySelector(s).click();const graph=document.querySelector('#review-graph'),{left,width}=graph.getBoundingClientRect();click(moment);graph.dispatchEvent(new MouseEvent('click',{clientX:left+width/4,bubbles:true}));click(moment);`));
    await until(new Function(`return document.querySelector('#selected-move-pill').textContent.replace(/\\s/g,'').includes(${JSON.stringify(last.move)})`),4000);});
  await step('live game: hides the review',async()=>{await go('/live0001');await until(isLocked,5000);if(await panel(reviewShown)) throw new Error('the review is visible');});
  await step('no script errors or blocked scripts',async()=>{const bad=await errors();if(bad.length) throw new Error(bad.join(' | '));});
}
