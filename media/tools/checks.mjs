// The lock and engine checks that check.mjs (Chrome) and check-firefox.mjs run on the built extension.
import {sleep} from './lib.mjs';
const petrov='e4 e5 Nf3 Nf6 Nxe5 Nxe4 Qe2 Nf6 Nc6+'.split(' ');
export const ROUTES={'/analysis':{ply:8,moves:petrov},'/live0001':{live:true,ply:4},'/done0001':{ply:31},'/mate0001':{ply:33},'/training':{ply:4},'/analysis/atomic':{ply:4,variant:'atomic'},'/analysis/ending':{ply:1,start:'4k3/8/8/8/8/8/4P3/4K2R w K - 0 1',moves:['Rh8+','Kd7']},'/analysis/stalemate':{ply:1,start:'7k/8/6K1/8/8/8/8/5Q2 w - - 0 1',moves:['Qf7']},'/analysis/chess960':{ply:1,variant:'chess960',moves:['O-O-O#'],positions:[{fen:'3k4/8/8/8/8/8/2R1R3/RK6 w A - 0 1'},{fen:'3k4/8/8/8/8/8/2R1R3/2KR4 b - - 1 1',last:['b1','c1'],check:'black'}]},'/analysis/chess960-king':{ply:1,variant:'chess960',moves:['Kc1'],positions:[{fen:'3k4/8/8/8/8/8/2R1R3/RK6 w A - 0 1'},{fen:'3k4/8/8/8/8/8/2R1R3/R1K5 b - - 1 1',last:['b1','c1']}]},'/':{ply:0},
  'https://www.chess.com/analysis':{ply:8,moves:petrov},'https://www.chess.com/game/live/1001':{live:true,ply:4},'https://www.chess.com/game/live/1002':{ply:31,mode:'observing'},'https://www.chess.com/puzzles/rated':{ply:4}};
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
  await step('chess.com analysis board: grades 4... Nf6 and draws arrows on it',async()=>{await chesscom('/analysis');await until(()=>/Nf6/.test(document.body.innerText)&&/Blunder/.test(document.body.innerText));await waitFor(()=>tab(()=>!!document.querySelector('wc-chess-board #second-board-overlay path')),5000);});
  await step('chess.com live game: locks',async()=>{await chesscom('/game/live/1001');await until(isLocked,5000);await sleep(1500);await locked();});
  await step('chess.com finished game: unlocks and grades 16. Qb8+',async()=>{await chesscom('/game/live/1002');await until(()=>/Qb8/.test(document.body.innerText)&&/Only move|Best/.test(document.body.innerText));});
  await step('chess.com, move to a live game without a page load: locks',async()=>{await tab(()=>history.pushState({},'','/game/live/1001'));await until(isLocked,5000);await sleep(1500);await locked();});
  await step('chess.com puzzle: locks',async()=>{await chesscom('/puzzles/rated');await until(isLocked,5000);await sleep(800);await locked();});
  await step('no script errors or blocked scripts',async()=>{const bad=await errors();if(bad.length) throw new Error(bad.join(' | '));});
}
