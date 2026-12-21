'use strict';
// Run: node tests/phase3-sync.cjs (isolated mock; no Firebase/network access).
async function verify(cloudSource,indexSource){
 const assert=(ok,msg)=>{if(!ok)throw Error(msg)},equal=(a,b,msg)=>assert(JSON.stringify(a)===JSON.stringify(b),msg);
 const body=cloudSource.slice(0,cloudSource.indexOf('window.CloudTraining={')).replaceAll('import.meta.url',"'https://example.test/cloud-sync-fedb-v1.js'");
 for(const m of indexSource.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g))if(m[2].trim())new Function(m[2]);
 new (Object.getPrototypeOf(async function(){}).constructor)("'use strict';\n"+cloudSource.replaceAll('import.meta.url',"'https://example.test/cloud-sync-fedb-v1.js'"));
 const doc=(id,data)=>({id,data:()=>data,exists:()=>data!==undefined});
 const snapshot=(docs,changes=docs.map(doc=>({doc,type:'added'})),metadata={})=>({docs,empty:!docs.length,metadata:{fromCache:false,hasPendingWrites:false,...metadata},docChanges:()=>changes});
 const data=new Map(),listeners=new Map();let live=[],fetches=0,reads=0,normalizations=0,writes=0,midTransaction=null,slowSettings=false;const timers=new Map();let timerId=0;
 const win={FIREBASE_ADMIN_EMAIL:'admin@example.test',FIREBASE_CONFIG:{apiKey:'mock',projectId:'mock',appId:'mock',authDomain:'mock'},StrengthApp:{normalizeCatalogExercise:e=>{normalizations++;return e;},getExercises:()=>live,replaceExercises:e=>{live=JSON.parse(JSON.stringify(e));},showSearch(){},refreshLists(){},refreshThumbnails(){},notifySyncError(){}}};
 const document={querySelector:()=>null,body:{classList:{toggle(){},remove(){}}}};
 const children=path=>[...data].filter(([k])=>k.startsWith(path+'/')&&k.split('/').length===path.split('/').length+1).map(([k,v])=>doc(k.split('/').pop(),v));
 const sdk={db:{},doc:(_,...p)=>p.join('/'),collection:(_,...p)=>p.join('/'),getDocFromServer:async p=>{reads++;return doc(p.split('/').pop(),data.get(p));},getDocsFromServer:async p=>{reads++;return snapshot(children(p));},onSnapshot(p,opts,cb){listeners.set(p,cb);if(!(slowSettings&&p==='users/slow/settings'))cb(snapshot(children(p)));return ()=>listeners.delete(p);},runTransaction:async(_,fn)=>{const ops=[];const result=await fn({get:async p=>doc(p.split('/').pop(),data.get(p)),set:(p,v)=>ops.push([p,v]),delete:p=>ops.push([p,null])});if(midTransaction){const f=midTransaction;midTransaction=null;await f();}for(const [p,v] of ops){writes++;if(v===null)data.delete(p);else data.set(p,v);}return result;},query:r=>r,limit:()=>1};
 const fetch=async u=>{fetches++;return {ok:true,json:async()=>u.pathname.endsWith('catalog-storage-v3.json')?{schema:3,files:['assets/public-catalog-aaaaaaaaaaaaaaaa-1.json'],count:3,enrollAfter:'2026-12-18T09:09:01Z'}:[{id:'base-1',name:'Base'},{id:'base-2',name:'Base two'},{id:'base-3',name:'Base three'}]};};
 const api=new Function('window','document','fetch','setTimeout','clearTimeout','URL','TextEncoder',"'use strict';\n"+body+'\nreturn {previewLegacyMigration,applyLegacyMigration,rollbackLegacyMigration,setAdminMode,migrationPlan,mergeRecordHistory,confirmedSnapshotMap,patchSnapshotMap,loadSession,onLocalSave,flush,metrics,loadPublicFiles,refresh,setSdk:v=>sdk=v,getPending:()=>[...pendingRecords],ready:()=>isReady()};')(win,document,fetch,(f,ms)=>{const id=++timerId;timers.set(id,{f,ms});return id;},id=>timers.delete(id),class{constructor(path){this.pathname=path;}},class{encode(s){return {length:s.length};}});
 api.setSdk(sdk);
 const a={id:'a',content:'1'},b={id:'b',content:'2'},c={id:'c',content:'3'};
 equal(api.mergeRecordHistory([a],[a,b],[a,c]),[a,c,b],'concurrent append preserves both records');
 equal(api.mergeRecordHistory([a,b],[b],[a,b,c]),[b,c],'concurrent delete preserves new remote record');
 equal(api.mergeRecordHistory([a],[a,b],[a,b]),[a,b],'retry is idempotent');
 for(const x of [[a],[{content:'no-id'}]]){let rejected=false;try{api.mergeRecordHistory(x,[{...x[0],content:'local'}],[{...x[0],content:'remote'}]);}catch{rejected=true;}assert(rejected,'conflicting or ambiguous legacy record must not be overwritten');}
 const events=[],receive=api.confirmedSnapshotMap((changes,full)=>events.push([changes.length,full]));
 receive(snapshot([doc('x',1)],[],{fromCache:true}));receive(snapshot([doc('x',1)],[]));receive(snapshot([doc('x',1)],[]));receive(snapshot([doc('x',2)],[],{hasPendingWrites:true}));receive(snapshot([doc('x',2)],[]));equal(events,[[1,true],[0,false],[1,true]],'server snapshot reconciliation');
 const existing=new Map([['x',{v:1}],['y',{v:2}]]);assert(!api.patchSnapshotMap(existing,[{type:'modified',doc:doc('x',{v:1})}],false,d=>d.data()).changed,'duplicate update does not render');
 const patch=api.patchSnapshotMap(existing,[{type:'modified',doc:doc('x',{v:3})}],false,d=>d.data());assert(patch.changed&&patch.next.get('y')===existing.get('y'),'only changed doc decoded');
 const marker=uid=>{data.set('users/'+uid+'/settings/private-catalog-v2',{initialized:true,mode:'overlay-v3'});data.set('users/'+uid+'/settings/migration',{done:true});};
 marker('A');const ref='users/A/records/base-1';data.set(ref,{history:[a]});
 await api.loadSession({uid:'A',email:'a'});assert(api.ready(),'established account ready');equal(reads,0,'no separate metadata/migration reads');equal(fetches,2,'manifest and static shard');
 api.refresh();assert(api.metrics().duplicateRendersSkipped>0,'unchanged render skipped');
 live[0].history.push(b);const n=normalizations;assert(api.onLocalSave({recordIds:['base-1']}),'record queued');equal(normalizations,n,'record save bypasses full catalog comparisons');
 data.set(ref,{history:[a,c]});assert(await api.flush(),'transaction succeeds');equal(data.get(ref).history,[a,c,b],'transaction preserves other device append');
 live[0].history.push({id:'d',content:'next'});api.onLocalSave({recordIds:['base-1']});midTransaction=()=>{live[0].history.push({id:'e',content:'during write'});api.onLocalSave({recordIds:['base-1']});};assert(!await api.flush()&&api.getPending().length===1,'later edit stays queued');assert(await api.flush(),'later edit saved');equal(data.get(ref).history.map(x=>x.id),['a','c','b','d','e'],'all five records preserved');
 await api.loadPublicFiles(['assets/public-catalog-aaaaaaaaaaaaaaaa-1.json']);equal(fetches,2,'static asset reuse within session');
 marker('B');await api.loadSession({uid:'B',email:'b'});assert(api.ready()&&!live.some(e=>e.history?.length),'account B cannot see A records');
 // A confirmed legacy snapshot is not converted or copied.
 data.set('users/legacy/settings/private-catalog-v2',{initialized:true,count:1});
 data.set('users/legacy/settings/migration',{done:true});
 data.set('users/legacy/personalExercises/legacy-1',{id:'legacy-1',name:'Private old action'});
 data.set('users/legacy/records/legacy-1',{history:[{id:'old',content:'legacy log'}]});
 const oldWrites=writes;
 await api.loadSession({uid:'legacy',email:'legacy'});assert(api.ready()&&live[0].id==='legacy-1'&&live[0].history[0].id==='old','legacy snapshot preserved');equal(writes,oldWrites,'no migration writes for old member');
 equal(reads,0,'established accounts skip public metadata read');
 marker('slow');slowSettings=true;const pending=api.loadSession({uid:'slow',email:'slow'});const fallback=[...timers.values()].filter(x=>x.ms===8000).at(-1);assert(fallback,'fallback timer exists');fallback.f();await pending;assert(api.ready(),'fallback snapshot supports login');equal(reads,1,'exactly one fallback server read');slowSettings=false;
 data.set('catalog/exercises',{initialized:true});const beforeEnrollWrites=writes;await api.loadSession({uid:'new',email:'new',metadata:{creationTime:'2026-12-21T00:00:00Z'}});assert(api.ready()&&live[0].id==='base-1','new member uses overlay');equal(writes-beforeEnrollWrites,2,'new member only writes two initialization markers');assert(!data.has('users/new/personalExercises/base-1'),'public item not copied for new member');
 // The owner/admin uses the public Firestore catalog but only their own logs.
 data.set('catalog/exercises/items/base-1',{id:'base-1',name:'Admin public action'});
 data.set('users/admin/settings/migration',{done:true});
 data.set('users/admin/records/base-1',{history:[{id:'admin-only',content:'private'}]});
 const beforeAdminWrites=writes;
 await api.loadSession({uid:'admin',email:'admin@example.test',emailVerified:true,providerData:[{providerId:'google.com'}]});
 assert(api.ready()&&api.metrics().mode==='admin-daily','administrator session initializes in strict module mode');
 equal(live[0].history.map(x=>x.id),['admin-only'],'admin only receives own private history');
 equal(writes,beforeAdminWrites,'established admin login performs no migration writes');
 assert(!listeners.has('catalog/exercises/items')&&live[0].name==='Base','admin daily uses static and no catalog listener');
 live[0].name='accidental edit';assert(!api.onLocalSave(),'admin daily blocks catalog writes');equal(live[0].name,'Base','admin daily restores definition');
 live[0].history.push({id:'admin-new',content:'new'});assert(api.onLocalSave({recordIds:['base-1']})&&await api.flush(),'admin daily can save own workouts');
 await api.setAdminMode('manage');assert(api.ready()&&api.metrics().mode==='admin-manage'&&listeners.has('catalog/exercises/items'),'admin live mode available');equal(live[0].name,'Admin public action','admin live catalog loaded');
 await api.setAdminMode('daily');assert(api.ready()&&!listeners.has('catalog/exercises/items'),'daily mode releases live listener');
 // Real migration code, mocked Firestore, including exact copy, private edit, hidden and custom.
 const u='migrate',prefix='users/'+u+'/',mref=prefix+'settings/private-catalog-v2',recordsRef=prefix+'records/base-1',listRef=prefix+'settings/exercise-lists-v1',galleryRef=prefix+'settings/exercise-thumbnail-base-1';
 const initialMarker={initialized:true,count:3};
 data.set(mref,initialMarker);data.set(prefix+'settings/migration',{done:true});
 const originals=[['base-1',{id:'base-1',name:'Base'}],['base-2',{id:'base-2',name:'My private edit',extra:'keep'}],['custom-a',{id:'custom-a',name:'My custom exercise'}]];
 for(const [id,v] of originals)data.set(prefix+'personalExercises/'+id,v);
 data.set(recordsRef,{history:[{id:'saved-history',content:'20 kg'}]});data.set(listRef,{lists:[{id:'my-list',name:'Yoga',icon:'yoga',exerciseIds:['base-1','custom-a']}]});data.set(galleryRef,{images:[],cover:'',hiddenSystem:[]});
 const protectedBefore=[recordsRef,listRef,galleryRef,'users/A/records/base-1','catalog/exercises/items/base-1'].map(k=>JSON.stringify(data.get(k)));
 await api.loadSession({uid:u,email:'member'});assert(api.ready(),'legacy ready for migration');
 const beforePreview=writes,preview=await api.previewLegacyMigration();
 equal(preview.summary,{publicCount:3,oldCount:3,identical:1,custom:1,modified:1,hidden:1,remaining:3},'conservative preview');equal(writes,beforePreview,'preview must have zero writes');
 let blocked=false;try{await api.applyLegacyMigration({...preview.backup,uid:'other'});}catch{blocked=true;}assert(blocked&&writes===beforePreview,'wrong account backup rejected');
 const stale=JSON.parse(JSON.stringify(preview.backup));stale.documents[0].data.name='wrong';
 blocked=false;try{await api.applyLegacyMigration(stale);}catch{blocked=true;}assert(blocked&&writes===beforePreview,'stale backup rejected');
 const migrated=await api.applyLegacyMigration(preview.backup);equal(migrated.removed,1,'only exact duplicate removed');assert(api.ready()&&api.metrics().mode==='overlay-v3','legacy switched to overlay');
 assert(!data.has(prefix+'personalExercises/base-1')&&data.get(prefix+'personalExercises/base-3')._cfitHidden===true,'duplicate removed and hidden preserved');
 equal(live.map(e=>e.id).sort(),originals.map(x=>x[0]).sort(),'IDs unchanged');equal(live.find(e=>e.id==='base-1').history[0].id,'saved-history','history remains linked');
 equal(data.get(prefix+'personalExercises/base-2'),originals[1][1],'private raw fields retained');
 equal([recordsRef,listRef,galleryRef,'users/A/records/base-1','catalog/exercises/items/base-1'].map(k=>JSON.stringify(data.get(k))),protectedBefore,'records, lists, gallery, other user and public unchanged');
 const back=await api.rollbackLegacyMigration(preview.backup);equal(back.restored,3,'rollback restores all original docs');
 equal(data.get(mref),initialMarker,'original marker restored');assert(!data.has(prefix+'personalExercises/base-3'),'generated hidden marker removed');
 for(const [id,v] of originals)equal(data.get(prefix+'personalExercises/'+id),v,'exact original document restored');
 assert(api.metrics().mode==='snapshot-v2'&&api.ready(),'snapshot usable after rollback');
 equal([recordsRef,listRef,galleryRef,'users/A/records/base-1','catalog/exercises/items/base-1'].map(k=>JSON.stringify(data.get(k))),protectedBefore,'rollback leaves protected data untouched');
 // A retained unknown field cannot be optimized away.
 const plan=api.migrationPlan(new Map([['base-1',{id:'base-1',name:'Base'}]]),[{id:'base-1',data:{id:'base-1',name:'Base',unknown:'important'}}]);equal(plan.identical.length,0,'unknown fields preserved');
 // Verify selective front-end replacement retains editor object identity.
 const start=indexSource.indexOf('  replaceExercises:(items,{full=true}={})=>{'),end=indexSource.indexOf('\n};',start);
 assert(start>=0&&end>start,'selective UI replacement present');
 const fn=indexSource.slice(start,end).trim().replace(/^replaceExercises:/,'');
 const oldA={id:'a',name:'A',history:[]},oldB={id:'b',name:'B',history:[]},state={exercises:[oldA,oldB],selectedId:'a',page:'search'};
 const render={all:0,detail:0,overview:0,manager:0};
 const replace=new Function('state','clone','migrateExercises','renderAll','renderDetail','renderOverview','renderManager','document','return ('+fn+');')(state,v=>JSON.parse(JSON.stringify(v)),v=>v,()=>render.all++,()=>render.detail++,()=>render.overview++,()=>render.manager++,{querySelector:()=>null});
 replace([{...oldA,history:[]},{...oldB,history:[b]}],{full:false});assert(state.exercises[0]===oldA&&!render.all&&!render.detail,'other exercise history does not rebuild active editor');
 replace([{...oldA,history:[a]},{...oldB,history:[b]}],{full:false});equal(render.detail,1,'selected history change refreshes detail only');equal(render.all,0,'record-only response avoids catalog rebuild');
 replace([{...oldA,name:'Renamed',history:[a]},{...oldB,history:[b]}],{full:false});equal(render.all,1,'definition change triggers full render');
 return {passed:true,explicitServerReads:reads,publicFetches:fetches,recordWrites:writes,metrics:api.metrics()};
}
if(require.main===module){const fs=require('node:fs'),path=require('node:path'),root=path.resolve(__dirname,'..');verify(fs.readFileSync(path.join(root,'cloud-sync-fedb-v1.js'),'utf8'),fs.readFileSync(path.join(root,'index.html'),'utf8')).then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{console.error(error);process.exitCode=1;});}
module.exports={verify};
