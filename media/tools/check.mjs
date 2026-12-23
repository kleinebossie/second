// Browser check: loads the built extension in Chrome, without a model, and checks the lock and the engine result.
// Usage: EXT=/tmp/second-build node check.mjs. It takes about 20 seconds and uses no chess server.
import fs from 'fs'; import os from 'os'; import path from 'path';
import {launch,openPanel,serve} from './lib.mjs';
import {ROUTES,lockAndEngineChecks,report} from './checks.mjs';
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'second-check-'));
const ctx=await launch({profile}); const b=ctx.board; ctx.routes=ROUTES;
try{
  await serve(b,ctx.routes); await b.goto('https://lichess.org/analysis'); const {p,logs}=await openPanel(ctx);
  await lockAndEngineChecks({goto:u=>b.goto(u),tab:f=>b.evaluate(f),panel:f=>p.evaluate(f),errors:()=>logs.filter(l=>/PAGEERROR|Content Security Policy/.test(l))});
}finally{await ctx.browser.close();
  // Windows can keep the profile files open for a moment after Chrome exits. A leftover temp folder is not a failed check.
  try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100});}catch(e){console.log(`left ${profile}: ${e.message}`);}}
report();
