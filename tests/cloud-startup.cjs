'use strict';
// Run: node tests/cloud-startup.cjs (no live Firebase calls).
async function verifyStartup(source){
 const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
 let reloads=0,loginCalls=0,rendered=[],authCallback=null,renderCount=0;
 const el=()=>({hidden:true,disabled:false,textContent:'',classList:{toggle(){},remove(){},add(){}}});
 const nodes=Object.fromEntries(['#googleLogin','#googleLogout','#cloudUser','#cloudStatus','#cloudBusy','#cloudBusyText','#publishCatalog'].map(k=>[k,el()]));
 const doc={querySelector:q=>nodes[q]||null,documentElement:{lang:'zh-Hant'},body:el()};
 const win={FIREBASE_CONFIG:{apiKey:'a',projectId:'b',appId:'c',authDomain:'d'},addEventListener(){},StrengthApp:{replaceExercises(rows){rendered=rows;renderCount++},showSearch(){},getExercises:()=>rendered,refreshThumbnails(){},refreshLists(){}}};
 const timers=new Map();let count=0;
 const fetch=async u=>({ok:true,json:async()=>[{id:'demo-'+u.pathname.match(/(\d)\.json$/)?.[1]+'-'+u.pathname.split('/').pop().replace('.json',''),name:'Public exercise'}]});
 let resolveSdk,rejectSdk;const sdkPromise=new Promise((resolve,reject)=>{resolveSdk=resolve;rejectSdk=reject});
 const code=source.replaceAll('import.meta.url',"'https://example.test/cloud-sync.js'").replace('void startCloud();','return {startCloud,metrics};');
 const api=new Function('window','document','fetch','setTimeout','clearTimeout','URL','location',"'use strict';\n"+code)(win,doc,fetch,(f,ms)=>{const id=++count;timers.set(id,{f,ms});return id;},id=>timers.delete(id),class{constructor(path){this.pathname=path;}},{reload(){reloads++}});
 const run=api.startCloud(()=>sdkPromise);
 for(let i=0;i<12;i++)await Promise.resolve();
 assert(rendered.length===7,'all public shards render before Firebase SDK resolves');
 assert(!nodes['#googleLogin'].hidden&&nodes['#googleLogin'].disabled,'login control visible while connecting');
 assert(nodes['#cloudStatus'].textContent.includes('訪客模式'),'public status visible');
 const watchdog=[...timers.values()].find(x=>x.ms===12000);assert(watchdog,'watchdog created');watchdog.f();
 assert(!nodes['#googleLogin'].disabled&&nodes['#googleLogin'].textContent==='重新連線','timeout exposes recovery');
 nodes['#googleLogin'].onclick();assert(reloads===1,'reconnect reloads');
 resolveSdk([{initializeApp:()=>({})},{getAuth:()=>({}),GoogleAuthProvider:class{setCustomParameters(){}},signInWithPopup:async()=>{loginCalls++},signOut:async()=>{},onAuthStateChanged:(auth,cb)=>{authCallback=cb}},{getFirestore:()=>({})}]);await run;
 assert(typeof authCallback==='function','auth listener registered');
 assert(!nodes['#googleLogin'].disabled&&nodes['#googleLogin'].textContent==='使用 Google 登入','late SDK completion restores login');
 const before=renderCount;authCallback(null);
 assert(rendered.length===7&&before===renderCount,'initial guest auth does not clear or rebuild catalog');
 await nodes['#googleLogin'].onclick();assert(loginCalls===1,'login invokes SDK');
 return {passed:true,publicExercises:rendered.length,publicShardFetches:api.metrics().publicShardFetches,renderCount};
}
if(require.main===module){const fs=require('node:fs'),path=require('node:path');verifyStartup(fs.readFileSync(path.resolve(__dirname,'../cloud-sync-fedb-v1.js'),'utf8')).then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(e);process.exitCode=1;});}
module.exports={verifyStartup};
