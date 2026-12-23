// node prep.mjs <dist> <out>: copy a build and pin a test-only extension ID so every build shares prof-master's model.
import fs from 'fs'; import crypto from 'crypto'; const [,,src,out]=process.argv; const kf=new URL('./testkey.txt',import.meta.url);
if(!fs.existsSync(kf)) fs.writeFileSync(kf,crypto.generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64'));
fs.rmSync(out,{recursive:true,force:true}); fs.cpSync(src,out,{recursive:true}); const m=JSON.parse(fs.readFileSync(out+'/manifest.json')); m.key=fs.readFileSync(kf,'utf8'); fs.writeFileSync(out+'/manifest.json',JSON.stringify(m,null,2));
