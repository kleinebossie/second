/** A pool of native Stockfish processes for the scripts that make training data. Set STOCKFISH to the program (Stockfish 18), and JOBS to the number of processes. */
import { type ChildProcess, spawn } from 'node:child_process';
import type { EngineEval, EnginePv } from '../../src/types.js';

const PROGRAM = process.env.STOCKFISH ?? 'stockfish';
const JOBS = Number(process.env.JOBS ?? 4);
const MAX_PLIES = 16;

class Engine {
  private process: ChildProcess = spawn(PROGRAM);
  private rest = '';
  private onLine: ((line: string) => void) | null = null;

  constructor() {
    this.process.stdout!.setEncoding('utf8');
    this.process.stdout!.on('data', (data: string) => {
      const lines = (this.rest + data).split('\n');
      this.rest = lines.pop()!;
      for (const line of lines) this.onLine?.(line);
    });
    this.send('setoption name Hash value 32');
  }

  private send(command: string): void {
    this.process.stdin!.write(`${command}\n`);
  }

  search(fen: string, depth: number, count: number): Promise<EngineEval> {
    const sign = fen.split(' ')[1] === 'w' ? 1 : -1;
    const pvs: EnginePv[] = [];
    return new Promise((resolve) => {
      this.onLine = (line) => {
        const score = / score (cp|mate) (-?\d+)/.exec(line);
        const moves = / pv (.*)$/.exec(line)?.[1].trim().split(' ');
        if (score && moves && !/ (?:lower|upper)bound /.test(line)) {
          const nr = Number(/ multipv (\d+)/.exec(line)?.[1] ?? 1);
          pvs[nr - 1] = { moves: moves.slice(0, MAX_PLIES), score: { type: score[1] as 'cp' | 'mate', value: Number(score[2]) * sign } };
        }
        if (line.startsWith('bestmove')) resolve({ fen, depth, source: 'local', pvs: pvs.filter(Boolean) });
      };
      for (const command of ['ucinewgame', `setoption name MultiPV value ${count}`, `position fen ${fen}`, `go depth ${depth}`]) this.send(command);
    });
  }

  stop(): void {
    this.process.kill();
  }
}

const engines = Array.from({ length: JOBS }, () => new Engine());
const free = [...engines];
const waiting: ((engine: Engine) => void)[] = [];
const seen = new Map<string, EngineEval>();

export async function search(fen: string, depth = 12, count = 1): Promise<EngineEval> {
  const key = `${fen}|${depth}|${count}`;
  const known = seen.get(key);
  if (known) return known;
  const engine = free.pop() ?? (await new Promise<Engine>((resolve) => waiting.push(resolve)));
  const found = await engine.search(fen, depth, count);
  const next = waiting.shift();
  if (next) next(engine);
  else free.push(engine);
  seen.set(key, found);
  return found;
}

export const stopEngines = (): void => engines.forEach((engine) => engine.stop());

/** Runs `work` for all items, `count` at a time, and keeps the order. */
export async function runAll<T, R>(items: T[], count: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let at = 0;
  const run = async (): Promise<void> => {
    while (at < items.length) {
      const i = at++;
      results[i] = await work(items[i]);
    }
  };
  await Promise.all(Array.from({ length: count }, run));
  return results;
}
