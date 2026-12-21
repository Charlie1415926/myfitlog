'use strict';
// Run: node tests/google-login.cjs (mock Firebase; no live data changes).
async function verifyLogin(source){
 const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
 const el=()=>({hidden:true,disabled:false,textContent:'',classList:{toggle(){},remove(){},add(){}}});
 const nodes=Object.fromEntries(['#googleLogin','#googleLogout','#cloudUser','#cloudStatus','#cloudBusy','#cloudBusyText','#publishCatalog'].map(k=>[k,el()]));
 const document={querySelector:q=>nodes[q]||null,documentElement:{lang:'zh-Hant'},body:el()};
 let rendered=[],sessions=[],observer,popupResult,auth={currentUser:null};
 const window={FIREBASE_CONFIG:{apiKey:'a',projectId:'b',appId:'c',authDomain:'d'},addEventListener(){},StrengthApp:{replaceExercises(rows){rendered=rows;},showSearch(){},getExercises:()=>rendered,refreshThumbnails(){},refreshLists(){}}};
 const timers=new Map();let tid=0;
 const fetch=async u=>({ok:true,json:async()=>[{id:u.pathname.split('/').pop().replace('.json',''),name:'Public exercise'}]});
 // Spy on the session boundary independently of the actual Firestore tests.
 let start=source.indexOf('async function loadSession(u){'),end=source.indexOf('async function publishCatalog(',start);
 assert(start>=0&&end>start,'session boundary found');
 const body=(source.slice(0,start)+'async function loadSession(u){user=u;sessions.push(u?.uid||null);roleUI();}'+source.slice(end)).replaceAll('import.meta.url',"'https://example.test/cloud-sync.js'").replace('void startCloud();','return {startCloud,metrics};');
 const api=new Function('window','document','fetch','setTimeout','clearTimeout','URL','location','sessions',"'use strict';\n"+body)(window,document,fetch,(f,ms)=>{let id=++tid;timers.set(id,{f,ms});return id;},id=>timers.delete(id),class{constructor(path){this.pathname=path;}},{reload(){}},sessions);
 const loader=async()=>[{initializeApp:()=>({})},{getAuth:()=>auth,GoogleAuthProvider:class{setCustomParameters(){}},signInWithPopup:()=>popupResult,signOut:async()=>{},onAuthStateChanged:(auth,cb)=>{observer=cb;}},{getFirestore:()=>({})}];
 await api.startCloud(loader);observer(null);
 for(let i=0;i<10;i++)await Promise.resolve();
 assert(rendered.length===7,'guest remains usable');
 let resolvePopup;popupResult=new Promise(r=>resolvePopup=r);
 let pending=nodes['#googleLogin'].onclick();
 assert(nodes['#googleLogin'].disabled,'double popup prevented');
 const timer=[...timers.values()].find(t=>t.ms===25000);assert(timer,'25 second result watchdog');timer.f();
 assert(!nodes['#googleLogin'].disabled&&api.metrics().loginPhase==='popup-timeout','timeout enables retry');
 const u={uid:'test-a',email:'a@example.test'};auth.currentUser=u;
 resolvePopup({user:u});await pending;
 assert(sessions.length===1&&sessions[0]==='test-a','valid popup result loads session when observer absent');
 observer(u);assert(sessions.length===1,'duplicate auth observer does not restart session');
 observer(null);auth.currentUser=null;
 popupResult=Promise.reject({code:'auth/popup-closed-by-user'});await nodes['#googleLogin'].onclick();
 assert(nodes['#cloudStatus'].textContent.includes('auth/popup-closed-by-user')&&api.metrics().loginCode==='auth/popup-closed-by-user','explicit error and safe code');
 assert(!nodes['#googleLogin'].disabled,'error allows retry');
 return {passed:true,sessions,diagnostic:api.metrics().loginCode};
}
if(require.main===module){const fs=require('node:fs'),path=require('node:path');verifyLogin(fs.readFileSync(path.resolve(__dirname,'../cloud-sync-fedb-v1.js'),'utf8')).then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(e);process.exitCode=1;});}
module.exports={verifyLogin};
