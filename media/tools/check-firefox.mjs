// Browser check: loads the built add-on in the installed Firefox, without a model, and checks the sidebar, the lock and the engine result.
// Usage: node check-firefox.mjs [../../extension/dist-firefox]. It takes about 40 seconds and uses no chess server.
import fs from 'fs'; import {fileURLToPath} from 'url';
import {launchFirefox,sleep} from './firefox.mjs';
import {ROUTES,lockAndEngineChecks,report,step,waitFor} from './checks.mjs';
const ext=process.argv[2]||fileURLToPath(new URL('../../extension/dist-firefox',import.meta.url));
const id=JSON.parse(fs.readFileSync(ext+'/manifest.json')).browser_specific_settings.gecko.id;
const c=await launchFirefox({ext,id}); c.routes=ROUTES;
const isOpen=()=>c.chrome(()=>SidebarController.isOpen);
const clickToolbarButton=()=>c.chrome(id=>{const {CustomizableUI}=ChromeUtils.importESModule('moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs');const w=id.replace(/[^a-z0-9_-]/g,'_')+'-browser-action';CustomizableUI.addWidgetToArea(w,'nav-bar');document.getElementById(w).querySelector('.unified-extensions-item-action-button').click();},id);
const pressExplainShortcut=()=>c.chrome(()=>{const k=[...document.querySelectorAll('keyset[id^="ext-keyset-id"] key')].find(k=>k.getAttribute('key')==='Q');k.doCommand();});
console.log(await c.chrome(()=>'Firefox '+Services.appinfo.version));
try{
  await c.goto('https://lichess.org/analysis');
  await step('toolbar button: opens and closes the sidebar',async()=>{await clickToolbarButton();await waitFor(isOpen,5000);await clickToolbarButton();await waitFor(async()=>!await isOpen(),5000);});
  await step('explain shortcut: opens the sidebar',async()=>{await pressExplainShortcut();await waitFor(isOpen,5000);await waitFor(()=>c.panel(()=>document.readyState==='complete').catch(()=>false),5000);});
  await lockAndEngineChecks({goto:c.goto,tab:c.tab,panel:c.panel,errors:c.panelErrors});
  await step('live game in a second window: this panel keeps its own board',async()=>{
    const keepsBoard=()=>c.panel(()=>/Blunder/.test(document.body.innerText)&&!/Locked/.test(document.querySelector('#status-indicator').textContent));
    await c.goto('https://lichess.org/analysis'); await waitFor(keepsBoard);
    await c.chrome(()=>openTrustedLinkIn('https://lichess.org/live0001','window'));
    // The second window opens with its own sidebar. Wait until that one has locked, then look at the first.
    await waitFor(()=>c.chrome(()=>{const w=[...Services.wm.getEnumerator('navigator:browser')].find(w=>w!==window),b=w?.SidebarController?.browser?.contentDocument?.getElementById('webext-panels-browser');
      return b?.browsingContext?.currentWindowGlobal?.getActor('MarionetteCommands').executeScript("return document.querySelector('#status-indicator')?.textContent==='Locked'",[],{async:false,sandboxName:'default',newSandbox:false})??false;}).catch(()=>false),10000);
    if(!await keepsBoard()) throw new Error('it changed to the other window');
    await c.chrome(()=>[...Services.wm.getEnumerator('navigator:browser')].filter(w=>w!==window).forEach(w=>w.close())); await sleep(500);
    if(!await keepsBoard()) throw new Error('it changed when the other window closed');});
}finally{await c.close();}
report();
