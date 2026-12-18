/* MyFitLog, isolated catalogs v2.
 * Guests: catalog/exercises/items (public, read only).
 * Admin: edits same public catalog; private workout records.
 * Members: users/{uid}/personalExercises (a one-time independent copy);
 *          users/{uid}/records (private workout logs).
 * Former overrides/exercises are READ ONLY sources for one-time migration.
 */
const $ = q => document.querySelector(q);
const cfg = window.FIREBASE_CONFIG || {};
const adminEmail = String(window.FIREBASE_ADMIN_EMAIL || '').trim().toLowerCase();
const configured = Boolean(cfg.apiKey && cfg.projectId && cfg.appId && cfg.authDomain);
const login = $('#googleLogin'), logout = $('#googleLogout');
const cloudUser = $('#cloudUser'), cloudStatus = $('#cloudStatus'), cloudBusy = $('#cloudBusy');
const status = s => { if(cloudStatus)cloudStatus.textContent=s; };
const copy = x => JSON.parse(JSON.stringify(x));
const key = x => String(x.id);
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
let sdk=null,user=null,isAdmin=false,catalogReady=false,publicLoaded=false;
let shared=new Map(),personal=new Map(),records=new Map(),recovery=new Map();
let personalLoaded=false,recordsLoaded=false;
let unsubs=[],generation=0,pendingShared=new Map(),pendingPersonal=new Map(),pendingRecords=new Map();
let timer=null,writing=false,lastError=null,migrating=false;
let guestRefreshTimer=null,confirmedSettings=null;
const PUBLIC_CACHE_TTL=120000;
const PUBLIC_CACHE_SCHEMA=1;
const publicCacheKey=()=>`cfitlog.publicCatalog.v${PUBLIC_CACHE_SCHEMA}:${cfg.projectId||''}`;
// Cache only confirmed PUBLIC catalog documents, never any private data.
function clearPublicCache(){try{localStorage.removeItem(publicCacheKey());}catch{}}
function readPublicCache(){
 try{
  const value=JSON.parse(localStorage.getItem(publicCacheKey())||'null'),age=Date.now()-value?.checkedAt;
  if(value?.schema!==PUBLIC_CACHE_SCHEMA||!Number.isFinite(age)||age<0||age>=PUBLIC_CACHE_TTL||!Array.isArray(value.rows)||!value.rows.length)return null;
  if(value.rows.some(e=>!e||typeof e!=='object'||!validThumbnailId(e.id))||new Set(value.rows.map(e=>e.id)).size!==value.rows.length)return null;
  return {rows:value.rows.map(withoutHistory),remaining:PUBLIC_CACHE_TTL-age};
 }catch{return null;}
}
function savePublicCache(rows){
 if(user||!catalogReady||!rows.length)return;
 try{const value=JSON.stringify({schema:PUBLIC_CACHE_SCHEMA,checkedAt:Date.now(),rows:rows.map(withoutHistory)});if(value.length<=2000000)localStorage.setItem(publicCacheKey(),value);}catch{}
}
const ownHistory=e=>Array.isArray(e.history)?copy(e.history):[];
function withoutHistory(e){const out=copy(e);delete out.history;delete out.rpe;return out;}
function isReady(){return Boolean(user&&catalogReady&&recordsLoaded&&(isAdmin?publicLoaded:personalLoaded));}
function busy(show,notice='正在載入資料…'){
  if(!cloudBusy)return;cloudBusy.hidden=!show;
  if(show){const el=$('#cloudBusyText');if(el)el.textContent=notice;}
}

/* Private thumbnail overrides: isolated from both catalogs and workout records. */
let thumbnailOverrides=new Map(),thumbnailReady=false;
const thumbnailPrefix='exercise-thumbnail-';
const validThumbnailId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(id);
function safeThumbnail(value){
 if(typeof value!=='string'||value.length>140000)return '';
 if(/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(value))return value;
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:'';}catch{return '';}
}
let thumbnailError='';
const galleryLimit=10;
const systemGalleryKeys=['system:start','system:end','system:combined'];
const emptyGallery=()=>({images:[],cover:'',hiddenSystem:[]});
const listDocId='exercise-lists-v1',listIcons=['arm','core','leg','yoga','brand'];
let exerciseLists=[];
const validListId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(id);
function normalizeLists(data){
 const rows=Array.isArray(data?.lists)?data.lists:[];
 return [...new Map(rows.filter(x=>validListId(x?.id)&&typeof x.name==='string'&&x.name.trim())
   .map(x=>[x.id,{id:x.id,name:x.name.trim().slice(0,80),icon:listIcons.includes(x.icon)?x.icon:'brand',
   exerciseIds:[...new Set(Array.isArray(x.exerciseIds)?x.exerciseIds.filter(validThumbnailId):[])]}])).values()];
}
async function mutateLists(operation){
 if(!user||!sdk||!thumbnailReady)throw Error('請先登入並等待私人清單同步');
 const uid=user.uid,g=generation,ref=sdk.doc(sdk.db,'users',uid,'settings',listDocId);
 const next=await sdk.runTransaction(sdk.db,async tx=>{
  if(g!==generation||user?.uid!==uid)throw Error('帳號已變更');
  const snap=await tx.get(ref),lists=normalizeLists(snap.data()),id=String(operation.id||'');
  const i=lists.findIndex(x=>x.id===id),folder=lists[i];
  if(operation.type==='create'||operation.type==='edit'){
   const name=String(operation.name||'').trim(),icon=operation.icon;
   const changingName=operation.type==='create'||operation.name!==undefined,changingIcon=operation.type==='create'||operation.icon!==undefined;
   if(!validListId(id)||(changingName&&(!name||name.length>80))||(changingIcon&&!listIcons.includes(icon)))throw Error('清單名稱或圖示格式錯誤');
   if(operation.type==='create'){
    if(folder)throw Error('清單已存在');
    if(lists.length>=100)throw Error('最多建立 100 個清單');
    lists.push({id,name,icon,exerciseIds:[]});
   }else{
    if(!folder)throw Error('清單已不存在');
    if(changingName)folder.name=name;
    if(changingIcon)folder.icon=icon;
    if(operation.removeExerciseIds!==undefined){
     if(!Array.isArray(operation.removeExerciseIds)||!operation.removeExerciseIds.every(validThumbnailId))throw Error('動作格式錯誤');
     const remove=new Set(operation.removeExerciseIds);
     folder.exerciseIds=folder.exerciseIds.filter(id=>!remove.has(id));
    }
   }
  }else{
   if(!folder)throw Error('清單已不存在');
   if(operation.type==='delete')lists.splice(i,1);
   else if(operation.type==='add'){
    // Lists store references only; never write an exercise or a record.
    const ids=Array.isArray(operation.exerciseIds)?operation.exerciseIds.filter(validThumbnailId):[];
    folder.exerciseIds=[...new Set([...folder.exerciseIds,...ids])];
   }else if(operation.type==='remove')folder.exerciseIds=folder.exerciseIds.filter(x=>x!==operation.exerciseId);
   else if(operation.type==='move'){
    const at=folder.exerciseIds.indexOf(operation.exerciseId),to=at+Number(operation.delta);
    if(at>=0&&Math.abs(operation.delta)===1&&to>=0&&to<folder.exerciseIds.length)
      [folder.exerciseIds[at],folder.exerciseIds[to]]=[folder.exerciseIds[to],folder.exerciseIds[at]];
   }else if(operation.type==='reorder'){
    const items=folder.exerciseIds,from=items.indexOf(operation.exerciseId),target=items.indexOf(operation.targetId);
    if(from<0||target<0||typeof operation.after!=='boolean')throw Error('清單已更新，請重新排序');
    if(from===target||from===(operation.after?target+1:target-1))return lists;
    const [item]=items.splice(from,1);
    // Resolve the anchor in this transaction so other additions are preserved.
    items.splice(items.indexOf(operation.targetId)+(operation.after?1:0),0,item);
   }else throw Error('未知清單操作');
  }
  const value={lists};
  if(new TextEncoder().encode(JSON.stringify(value)).length>750000)throw Error('清單資料已達容量上限');
  tx.set(ref,value);return lists;
 });
 if(g!==generation||user?.uid!==uid)throw Error('帳號已變更');
 exerciseLists=next;window.StrengthApp?.refreshLists?.();
}

function normalizeGallery(data){
 const old=safeThumbnail(data?.image);
 const images=Array.isArray(data?.images)?data.images.slice(0,galleryLimit).map(x=>({id:String(x?.id||''),url:safeThumbnail(x?.url)})).filter(x=>/^[A-Za-z0-9_-]{1,80}$/.test(x.id)&&x.url):old?[{id:'legacy',url:old}]:[];
 const unique=[...new Map(images.map(x=>[x.id,x])).values()];
 const cover=typeof data?.cover==='string'?data.cover:old?'personal:legacy':'';
 return {images:unique,cover:cover.length<=100?cover:'',hiddenSystem:[...new Set(Array.isArray(data?.hiddenSystem)?data.hiddenSystem.filter(x=>systemGalleryKeys.includes(x)):[])]};
}
function thumbnailListener(){
 const uid=user.uid,g=generation;
 const collection=sdk.collection(sdk.db,'users',uid,'settings');
 const active=()=>g===generation&&user?.uid===uid;
 const repaint=()=>window.StrengthApp?.refreshThumbnails?.();
 const apply=snap=>{
  if(!active())return;
  confirmedSettings={privateInitialized:snap.docs.find(d=>d.id==='private-catalog-v2')?.data()?.initialized===true,recordsMigrated:snap.docs.find(d=>d.id==='migration')?.data()?.done===true};
  const incoming=new Map(snap.docs.filter(d=>d.id.startsWith(thumbnailPrefix)).map(d=>[d.id.slice(thumbnailPrefix.length),normalizeGallery(d.data())]));
  const incomingLists=normalizeLists(snap.docs.find(d=>d.id===listDocId)?.data());
  const galleriesChanged=!thumbnailReady||incoming.size!==thumbnailOverrides.size||[...incoming].some(([id,v])=>!same(v,thumbnailOverrides.get(id)));
  const listsChanged=!thumbnailReady||!same(exerciseLists,incomingLists);
  thumbnailOverrides=incoming;exerciseLists=incomingLists;
  thumbnailReady=true;thumbnailError='';
  if(galleriesChanged)repaint();
  if(listsChanged)window.StrengthApp?.refreshLists?.();
 };
 const fail=e=>{if(!active())return;thumbnailError=e?.code==='permission-denied'?'Firestore 權限不足':(e?.message||'私人設定同步失敗');repaint();window.StrengthApp?.refreshLists?.();};
 // One authoritative snapshot, with the original server read as a fallback.
 let fallbackStarted=false,fallbackTimer=null,settled=false,resolveInitial;
 const initial=new Promise(resolve=>{resolveInitial=resolve;});
 const settle=value=>{if(settled)return;settled=true;clearTimeout(fallbackTimer);resolveInitial(value);};
 const fallback=()=>{
  if(!active()||thumbnailReady||fallbackStarted)return;
  fallbackStarted=true;
  sdk.getDocsFromServer(collection).then(snap=>{if(active()&&!thumbnailReady)apply(snap);settle(active()?confirmedSettings:null);}).catch(e=>{if(active()&&!thumbnailReady)fail(e);settle(null);});
 };
 const unsub=sdk.onSnapshot(collection,{includeMetadataChanges:true},snap=>{
  if(!active()||snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
  apply(snap);settle(confirmedSettings);
 },e=>{if(!active())return;fail(e);fallback();});
 fallbackTimer=setTimeout(()=>{fallback();settle(active()?confirmedSettings:null);},4000);
 unsubs.push(()=>{unsub();settle(null);});
 return initial;
}
async function mutateGallery(id,operation){
 if(!user||!sdk||!thumbnailReady||!validThumbnailId(id))throw Error('請先登入並確認個人圖片同步權限');
 const uid=user.uid,g=generation,ref=sdk.doc(sdk.db,'users',uid,'settings',thumbnailPrefix+id);
 const current=window.StrengthApp?.systemGalleryIds?window.StrengthApp.systemGalleryIds(id):window.systemGallery?.({id})?.map(x=>x.id);
 if(!Array.isArray(current))throw Error('請等待預設圖片資訊載入完成');
 const defaults=current.filter(x=>systemGalleryKeys.includes(x));
 const next=await sdk.runTransaction(sdk.db,async tx=>{
  if(g!==generation||user?.uid!==uid)throw Error('帳號已變更');
  const snap=await tx.get(ref),v=normalizeGallery(snap.data());
  if(operation.type==='add'){
   if(v.images.length+defaults.filter(x=>!v.hiddenSystem.includes(x)).length>=galleryLimit)throw Error('每個動作最多 10 張圖片（含預設圖片），請先刪除圖片');
   const url=safeThumbnail(operation.url);if(!url)throw Error('圖片格式不支援或超過容量限制');
   if(!/^[A-Za-z0-9_-]{1,80}$/.test(operation.id||''))throw Error('圖片識別碼無效');
    v.images.push({id:operation.id,url});
    if(new TextEncoder().encode(JSON.stringify(v)).length>1010000)throw Error('此動作圖片儲存容量已滿，請選擇較小圖片或圖片網址');
  }else if(operation.type==='delete'){
   v.images=v.images.filter(x=>x.id!==operation.id);
   if(v.cover==='personal:'+operation.id)v.cover='';
  }else if(operation.type==='deleteSystem'){
    if(!defaults.includes(operation.id))throw Error('預設圖片已不存在');
    v.hiddenSystem=[...new Set([...v.hiddenSystem,operation.id])];
    if(v.cover===operation.id)v.cover='';
   }else if(operation.type==='restore'){
    const shortfall=Math.max(0,v.images.length+defaults.length-galleryLimit);
    if(shortfall)throw Error('請先刪除 '+shortfall+' 張圖片，預留 '+defaults.length+' 張預設圖片所需容量，再恢復預設封面');
    v.hiddenSystem=[];v.cover='';
   }else if(operation.type==='cover'){
   const cover=String(operation.cover||'');
   if(cover.startsWith('system:')&&(!defaults.includes(cover)||v.hiddenSystem.includes(cover)))throw Error('預設圖片目前不可用');
    if(cover.startsWith('personal:')&&!v.images.some(x=>'personal:'+x.id===cover))throw Error('圖片已不存在');
   if(cover&&!/^(personal:[A-Za-z0-9_-]{1,80}|system:[A-Za-z0-9_-]{1,80})$/.test(cover))throw Error('封面格式錯誤');
   v.cover=cover;
  }else if(operation.type==='move'){
   const i=v.images.findIndex(x=>x.id===operation.id),j=i+operation.delta;
   if(i>=0&&j>=0&&j<v.images.length)[v.images[i],v.images[j]]=[v.images[j],v.images[i]];
  }else throw Error('未知操作');
  tx.set(ref,v);return v;
 });
 if(g!==generation||user?.uid!==uid)throw Error('帳號已變更');
 thumbnailOverrides.set(id,next);window.StrengthApp?.refreshThumbnails?.();
}
function roleUI(){
 document.body.classList.toggle('cloud-guest',!user);
 document.body.classList.remove('cloud-viewer');
 if(login)login.hidden=!!user;if(logout)logout.hidden=!user;
 if(cloudUser)cloudUser.textContent=!user?'訪客（只讀公用動作）':
   (user.displayName||user.email||'Google 使用者')+(isAdmin?' · 管理員（公用動作）':' · 獨立私人動作庫');
 const publish=$('#publishCatalog');if(publish)publish.hidden=!user||!isAdmin||catalogReady;
 const note=$('#currentUserUid');if(note){note.textContent='';note.hidden=true;}
}
function merged(base,pending){const out=new Map(base);for(const [id,v] of pending){if(v===null)out.delete(id);else out.set(id,v);}return out;}
function effectiveRecord(id){if(pendingRecords.has(id))return copy(pendingRecords.get(id)||[]);return copy(records.get(id)||[]);}
// Present corrected HYROX Wall Balls tags for the legacy public item only.
function publicExerciseMuscleCorrection(id,e){
 if(id!=='excel-7'||!e||e.name!=='丟藥球'||!String(e.primary||'').includes('核心旋轉'))return e;
 return {...e,primary:'股四頭肌、臀大肌、三角肌前束',secondary:'肱三頭肌、核心穩定',
   primaryMuscles:['quads','glutes','shoulders'],secondaryMuscles:['triceps','abs']};
}
function refresh(){
 const source=!user?merged(shared,pendingShared):
   (isAdmin?(catalogReady?merged(shared,pendingShared):recovery):merged(personal,pendingPersonal));
 const items=[...source].map(([id,e])=>({...copy(!user||isAdmin?publicExerciseMuscleCorrection(id,e):e),id,history:user&&recordsLoaded?effectiveRecord(id):[]}));
 window.StrengthApp.replaceExercises(items);
 if(!user)window.StrengthApp.showSearch();
}
function errorText(e){
 console.error('Firebase',e);
 if(e?.code==='permission-denied')return 'Firestore 權限不足，請先發布此版本的 firestore.rules';
 if(e?.code==='auth/unauthorized-domain')return 'Netlify 網域尚未加入 Firebase 授權';
 if(e?.code==='auth/popup-blocked')return '登入視窗被封鎖';
 return e?.message||'未知錯誤';
}
function stopListeners(){generation++;clearTimeout(timer);clearTimeout(guestRefreshTimer);guestRefreshTimer=null;for(const f of unsubs)try{f();}catch{}unsubs=[];}
function publicListener(){
 const g=generation;
 const unsub=sdk.onSnapshot(sdk.collection(sdk.db,'catalog','exercises','items'),{includeMetadataChanges:true},snap=>{
   if(g!==generation)return;
   // Never merge admin's live shared list into a signed-in member's private copy.
   if(user&&!isAdmin)return;
   if(snap.metadata.fromCache&&(!publicLoaded||!user))return;
   shared=new Map(snap.docs.map(d=>[d.id,{...d.data(),id:d.id}]));publicLoaded=true;
   if(!user&&!snap.metadata.fromCache&&!snap.metadata.hasPendingWrites){if(shared.size)savePublicCache([...shared.values()]);else clearPublicCache();}
   refresh();
   if(!snap.metadata.fromCache&&!writing)status(catalogReady?'共用動作庫已載入':'共用動作庫尚未發布');
 },e=>status('公用動作載入失敗：'+errorText(e)));
 unsubs.push(unsub);
}
function startGuestCatalog(){
 const g=generation,cached=catalogReady?readPublicCache():null;
 if(!cached){publicListener();return;}
 shared=new Map(cached.rows.map(e=>[e.id,e]));publicLoaded=true;refresh();
 status('訪客模式：使用近期公用動作快取，稍後確認更新');
 // Short cache window; then resume the original realtime public listener.
 guestRefreshTimer=setTimeout(()=>{guestRefreshTimer=null;if(g===generation&&!user)publicListener();},cached.remaining);
}
function personalListener(){
 const uid=user.uid,g=generation;
 const unsub=sdk.onSnapshot(sdk.collection(sdk.db,'users',uid,'personalExercises'),{includeMetadataChanges:true},snap=>{
  if(g!==generation||user?.uid!==uid)return;
  if(snap.metadata.fromCache&&!personalLoaded)return;
  personal=new Map(snap.docs.map(d=>[d.id,{...d.data(),id:d.id}]));personalLoaded=true;
  refresh();
  if(!snap.metadata.fromCache&&!writing&&!pendingPersonal.size)status('獨立私人動作庫已同步');
 },e=>status('私人動作讀取失敗：'+errorText(e)));
 unsubs.push(unsub);
}
function recordListener(){
 const uid=user.uid,g=generation;
 const unsub=sdk.onSnapshot(sdk.collection(sdk.db,'users',uid,'records'),{includeMetadataChanges:true},snap=>{
  if(g!==generation||user?.uid!==uid)return;
  if(snap.metadata.fromCache&&!recordsLoaded)return;
  records=new Map(snap.docs.map(d=>[d.id,Array.isArray(d.data().history)?d.data().history:[]]));recordsLoaded=true;
  refresh();
  if(!snap.metadata.fromCache&&!writing&&!pendingRecords.size)status('私人訓練紀錄已同步');
 },e=>status('私人訓練紀錄讀取失敗：'+errorText(e)));
 unsubs.push(unsub);
}
async function loadCatalogMetadata(){
 const d=await sdk.getDocFromServer(sdk.doc(sdk.db,'catalog','exercises'));
 catalogReady=d.exists()&&d.data()?.initialized===true;
}
async function migrateRecords(u,g){
 const uid=u.uid,marker=sdk.doc(sdk.db,'users',uid,'settings','migration');
 if(g!==generation||user?.uid!==uid||confirmedSettings?.recordsMigrated)return;
 const m=await sdk.getDocFromServer(marker);
 if(g!==generation||user?.uid!==uid||m.data()?.done)return;
 const saved=await sdk.getDocsFromServer(sdk.collection(sdk.db,'users',uid,'records'));
 if(g!==generation||user?.uid!==uid)return;
 if(!saved.empty){await sdk.setDoc(marker,{done:true,source:'already-present'});return;}
 const old=await sdk.getDocsFromServer(sdk.collection(sdk.db,'users',uid,'exercises'));
 if(g!==generation)return;
 const histories=old.docs.map(d=>({id:d.id,history:ownHistory(d.data())})).filter(x=>x.history.length);
 for(let i=0;i<histories.length;i+=200){
  const batch=sdk.writeBatch(sdk.db);
  for(const x of histories.slice(i,i+200))batch.set(sdk.doc(sdk.db,'users',uid,'records',x.id),{history:x.history});
  await batch.commit();if(g!==generation)return;
 }
 await sdk.setDoc(marker,{done:true,source:'legacy-exercises',count:histories.length});
}
async function initializePersonalCatalog(u,g){
 // The migration marker is the switch. The shared catalog is copied ONCE, not merged on every login.
 const uid=u.uid,marker=sdk.doc(sdk.db,'users',uid,'settings','private-catalog-v2');
 if(g!==generation||user?.uid!==uid||confirmedSettings?.privateInitialized)return;
 const marked=await sdk.getDocFromServer(marker);
 if(g!==generation||user?.uid!==uid||marked.data()?.initialized)return;
 const [base,ov,existing,legacy]=await Promise.all([
  sdk.getDocsFromServer(sdk.collection(sdk.db,'catalog','exercises','items')),
  sdk.getDocsFromServer(sdk.collection(sdk.db,'users',uid,'overrides')),
  sdk.getDocsFromServer(sdk.collection(sdk.db,'users',uid,'personalExercises')),
  sdk.getDocsFromServer(sdk.collection(sdk.db,'users',uid,'exercises'))
 ]);
 if(g!==generation)return;
 // Preserve previously created personal documents; overlay-specific changes take priority.
 const frozen=new Map(base.docs.map(d=>[d.id,withoutHistory({...d.data(),id:d.id})]));
 for(const d of ov.docs){const v=d.data();if(v.deleted===true)frozen.delete(d.id);else if(v.exercise)frozen.set(d.id,withoutHistory({...v.exercise,id:d.id}));}
 // Recover older personal additions without resurrecting the 82 Excel baseline.
 for(const d of legacy.docs){if(d.id.startsWith('custom-')&&!frozen.has(d.id))frozen.set(d.id,withoutHistory({...d.data(),id:d.id}));}
 for(const d of existing.docs)frozen.set(d.id,withoutHistory({...d.data(),id:d.id}));
 if(!base.docs.length&&!ov.docs.length&&!existing.docs.length&&!legacy.docs.length)
  throw Error('共用動作庫未含資料，已停止首次複製，避免建立空白會員庫');
 const missing=[...frozen].filter(([id])=>!existing.docs.some(d=>d.id===id));
 // A typical catalog contains ~82 items; a single atomic batch prevents half-completed initialization.
 if(missing.length<450){
  const batch=sdk.writeBatch(sdk.db);
  for(const [id,e] of missing)batch.set(sdk.doc(sdk.db,'users',uid,'personalExercises',id),e);
  batch.set(marker,{initialized:true,source:'shared-snapshot-plus-previous-private-edits',count:frozen.size,createdAt:new Date().toISOString()});
  await batch.commit();
 }else{
  // Large catalogs: idempotent partial batches, marker only after all documents land.
  for(let i=0;i<missing.length;i+=200){const batch=sdk.writeBatch(sdk.db);
   for(const [id,e] of missing.slice(i,i+200))batch.set(sdk.doc(sdk.db,'users',uid,'personalExercises',id),e);
   await batch.commit();if(g!==generation)return;
  }
  await sdk.setDoc(marker,{initialized:true,source:'shared-snapshot-plus-previous-private-edits',count:frozen.size,createdAt:new Date().toISOString()});
 }
}
async function legacyAdminPreview(u,g){
 const snap=await sdk.getDocsFromServer(sdk.collection(sdk.db,'users',u.uid,'exercises'));
 if(g!==generation)return;
 recovery=new Map(snap.docs.map(d=>[d.id,withoutHistory({...d.data(),id:d.id})]));
 if(recovery.size){refresh();status(`管理員舊版救援：讀取 ${recovery.size} 個動作。請先匯出備份再發布共用庫。`);}
}
async function loadSession(u){
 stopListeners();confirmedSettings=null;thumbnailOverrides.clear();exerciseLists=[];thumbnailReady=false;thumbnailError='';user=u;isAdmin=Boolean(u&&u.emailVerified===true&&u.providerData?.some(p=>p.providerId==='google.com')&&String(u.email||'').trim().toLowerCase()===adminEmail);
 catalogReady=false;publicLoaded=false;personalLoaded=false;recordsLoaded=false;
 shared=new Map();personal=new Map();records=new Map();recovery=new Map();
 pendingShared.clear();pendingPersonal.clear();pendingRecords.clear();writing=false;lastError=null;
 roleUI();refresh();busy(true,'正在載入資料與確認帳號…');
 const g=generation;
 if(isAdmin)clearPublicCache();
 const settingsInitial=u?thumbnailListener():null;
 try{
  await loadCatalogMetadata();if(g!==generation)return;
  if(settingsInitial){await settingsInitial;if(g!==generation)return;}
   if(!u){status('訪客模式：只能讀取公用動作，沒有任何私人紀錄');startGuestCatalog();}
  else if(isAdmin){
   if(!catalogReady)await legacyAdminPreview(u,g);
   if(g!==generation)return;
   if(catalogReady)publicListener();
   if(catalogReady){await migrateRecords(u,g);if(g!==generation)return;recordListener();}
   else status('共用動作庫尚未發布，管理員可先備份舊資料並發布');
  }else{
   if(!catalogReady)throw Error('管理員尚未發布共用動作庫，無法初始化會員私人動作');
   await initializePersonalCatalog(u,g);if(g!==generation)return;
   await migrateRecords(u,g);if(g!==generation)return;
   personalListener();recordListener();
   status('私人動作庫已獨立建立，正在載入…');
  }
  roleUI();refresh();
 }catch(e){if(g===generation)status('雲端載入失敗：'+errorText(e)+'。既有資料不會被清除。');}
 finally{if(g===generation)busy(false);}
}
async function publishCatalog(rows){
 if(!user||!isAdmin||!sdk||catalogReady||migrating)return;
 const list=rows.map(withoutHistory);if(!list.length){status('沒有可發布的動作');return;}
 if(!confirm(`發布 ${list.length} 個管理員動作到公用庫？\n訓練紀錄不會公開；其他已登入會員的獨立動作庫不會改變。`))return;
 migrating=true;busy(true,'正在發布公用動作庫…');const g=generation;
 try{
  const meta=sdk.doc(sdk.db,'catalog','exercises'),current=await sdk.getDocFromServer(meta);
  if(current.data()?.initialized)throw Error('共用庫已建立，請重新整理');
  for(let i=0;i<list.length;i+=150){const batch=sdk.writeBatch(sdk.db);
   for(const e of list.slice(i,i+150))batch.set(sdk.doc(sdk.db,'catalog','exercises','items',key(e)),e);
   await batch.commit();
  }
  await sdk.setDoc(meta,{initialized:true,count:list.length,createdAt:new Date().toISOString()});
  if(g!==generation)return;
  catalogReady=true;shared=new Map(list.map(e=>[key(e),e]));recovery=new Map();publicLoaded=true;
  refresh();roleUI();publicListener();
  await migrateRecords(user,g);if(g===generation)recordListener();
  status(`已發布 ${list.length} 個公用動作，不會修改已建立的會員私人庫`);
 }catch(e){status('發布失敗：'+errorText(e));}
 finally{migrating=false;if(g===generation)busy(false);}
}
async function seedFromAdmin(){
 if(!isAdmin||!user)return;
 busy(true,'正在讀取管理員舊版資料…');
 try{const snap=await sdk.getDocsFromServer(sdk.collection(sdk.db,'users',user.uid,'exercises'));
  const rows=snap.docs.map(d=>({...d.data(),id:d.id}));
  if(rows.length)await publishCatalog(rows);
  else if(confirm('無舊版管理員資料，確定使用 Excel 初始動作建立公用庫嗎？'))await publishCatalog(window.StrengthApp.initialExercises());
 }catch(e){status('讀取管理員舊資料失敗：'+errorText(e));}
 finally{busy(false);}
}
function collectChanges(){
 if(!isReady())return;
 const live=new Map(window.StrengthApp.getExercises().map(e=>[key(e),e]));
 const source=isAdmin?merged(shared,pendingShared):merged(personal,pendingPersonal);
 const target=isAdmin?pendingShared:pendingPersonal;
 // Compare against what was displayed so an unrelated save cannot queue this correction for Firestore.
 for(const [id,e] of live){const next=withoutHistory(e),original=source.get(id);
   const displayed=isAdmin?publicExerciseMuscleCorrection(id,original):original;
   if(!same(next,displayed))target.set(id,next);
 }
 for(const id of source.keys())if(!live.has(id))target.set(id,null);
 for(const [id,e] of live){const log=ownHistory(e),old=effectiveRecord(id);
  if(!same(log,old))pendingRecords.set(id,log.length?log:null);
 }
 // Deleted actions' historical logs remain untouched in the private records collection.
}
function onLocalSave(){
 if(!user){status('訪客不能修改；請先登入');refresh();return false;}
 if(!isReady()){status('私人資料尚未載入，沒有儲存！');refresh();return false;}
 collectChanges();
 if(!pendingShared.size&&!pendingPersonal.size&&!pendingRecords.size)return true;
 status('已排入同步，等待 Firestore 確認…');
 clearTimeout(timer);timer=setTimeout(flush,180);return true;
}
async function flush(){
 clearTimeout(timer);if(writing||!sdk||!isReady())return false;
 if(!pendingShared.size&&!pendingPersonal.size&&!pendingRecords.size)return true;
 writing=true;lastError=null;const g=generation,uid=user.uid;
 const cat=new Map(pendingShared),priv=new Map(pendingPersonal),log=new Map(pendingRecords);
 status('正在寫入 Firestore…');
 try{
  if(cat.size&&!isAdmin)throw Error('非管理員不可修改公用庫');
  const ops=[...[...cat].map(([id,val])=>({type:'shared',id,val})),
   ...[...priv].map(([id,val])=>({type:'personal',id,val})),
   ...[...log].map(([id,val])=>({type:'records',id,val}))];
  for(let i=0;i<ops.length;i+=150){const batch=sdk.writeBatch(sdk.db);
   for(const op of ops.slice(i,i+150)){
    const ref=op.type==='shared'?sdk.doc(sdk.db,'catalog','exercises','items',op.id):
      sdk.doc(sdk.db,'users',uid,op.type==='personal'?'personalExercises':'records',op.id);
    if(op.val===null)batch.delete(ref);else batch.set(ref,op.type==='records'?{history:op.val}:op.val);
   }
   await batch.commit();if(g!==generation)return false;
  }
  for(const [id,v] of cat){if(v===null)shared.delete(id);else shared.set(id,v);if(same(pendingShared.get(id),v))pendingShared.delete(id);}
  for(const [id,v] of priv){if(v===null)personal.delete(id);else personal.set(id,v);if(same(pendingPersonal.get(id),v))pendingPersonal.delete(id);}
  for(const [id,v] of log){if(v===null)records.delete(id);else records.set(id,v);if(same(pendingRecords.get(id),v))pendingRecords.delete(id);}
  refresh();status(isAdmin?'Firestore 已確認：公用動作與私人訓練紀錄已儲存':'Firestore 已確認：獨立私人動作與紀錄已儲存');
  return !(pendingShared.size||pendingPersonal.size||pendingRecords.size);
 }catch(e){lastError=e;status('雲端儲存失敗（尚未確認）︰'+errorText(e)+'。請匯出 JSON 備份並勿登出。');return false;}
 finally{writing=false;if(!lastError&&(pendingShared.size||pendingPersonal.size||pendingRecords.size)&&g===generation){clearTimeout(timer);timer=setTimeout(flush,250);}}
}

// Explicit public snapshot operations. These write ONLY personalExercises and never records.
async function publicCatalogSnapshot(){
 const snap=await sdk.getDocsFromServer(sdk.collection(sdk.db,'catalog','exercises','items'));
 if(snap.empty)throw Error('公用動作庫目前沒有資料，為避免清空個人動作，已取消操作');
 return new Map(snap.docs.map(d=>[d.id,withoutHistory({...d.data(),id:d.id})]));
}
function memberOperationsAllowed(){
 if(!user||isAdmin||!isReady())throw Error('請以一般會員登入並等待私人資料同步完成');
}
async function writePersonalMutations(changes){
 memberOperationsAllowed();
 if(writing||pendingPersonal.size||pendingRecords.size||pendingShared.size){
  while(writing)await new Promise(r=>setTimeout(r,80));
  if(!await flush())throw Error('前一筆修改尚未同步，請先處理雲端同步狀態');
 }
 const uid=user.uid,g=generation;
 // Keep local catalogs unchanged until confirmed server-side commit.
 const operations=[...changes];
 for(let i=0;i<operations.length;i+=150){
  const batch=sdk.writeBatch(sdk.db);
  for(const [id,val] of operations.slice(i,i+150)){
   const ref=sdk.doc(sdk.db,'users',uid,'personalExercises',id);
   if(val===null)batch.delete(ref);else batch.set(ref,withoutHistory(val));
  }
  await batch.commit();
  if(g!==generation||user?.uid!==uid)throw Error('帳號已變更，請重新登入確認結果');
 }
 for(const [id,val] of operations){if(val===null)personal.delete(id);else personal.set(id,withoutHistory(val));}
 refresh();
 status(`Firestore 已確認更新 ${operations.length} 個私人動作，訓練紀錄未修改`);
 return {ok:true,updated:operations.length};
}
async function syncExerciseFromPublic(id,hint={}){
 try{
  memberOperationsAllowed();
  const targetId=String(id);
  // Match exact document ID first; old imported copies can have a different ID.
  let candidate=null;
  const snapshot=await sdk.getDocFromServer(sdk.doc(sdk.db,'catalog','exercises','items',targetId));
  if(snapshot.exists())candidate={...snapshot.data(),id:targetId};
  if(!candidate){
   const all=await publicCatalogSnapshot();
   const norm=v=>String(v||'').trim().replace(/\s+/g,'').toLocaleLowerCase();
   const name=norm(hint.name||personal.get(targetId)?.name);
   const large=norm(hint.large||personal.get(targetId)?.large);
   const detail=norm(hint.detail||personal.get(targetId)?.detail);
   let matches=[...all.values()].filter(e=>norm(e.name)===name&&norm(e.large)===large&&norm(e.detail)===detail);
   if(!matches.length)matches=[...all.values()].filter(e=>norm(e.name)===name);
   if(matches.length!==1)throw Error(matches.length?'公用動作庫有多個同名動作，無法自動判斷要同步哪一個':'公用動作庫找不到對應動作，可能已被管理員刪除或更名');
   candidate=matches[0];
  }
  // Keep the member's own ID so private records remain associated with this exercise.
  // The public document is copied as DATA ONLY; records live in /records, untouched.
  const updated={...candidate,id:targetId};
  const result=await writePersonalMutations([[targetId,updated]]);
  status('Firestore 已確認同步公用動作：'+(updated.name||targetId)+'；訓練紀錄未修改');
  return result;
 }catch(e){const message=errorText(e);status('同步單一動作失敗：'+message);return {ok:false,error:message};}
}
async function inspectPublicRestore(){
 try{memberOperationsAllowed();const pub=await publicCatalogSnapshot();const custom=[...personal.keys()].filter(id=>!pub.has(id));return {ok:true,publicCount:pub.size,personalCount:personal.size,customCount:custom.length};}
 catch(e){return {ok:false,error:errorText(e)}}
}
async function restorePersonalFromPublic({removeCustom=false}={}){
 try{memberOperationsAllowed();
  const pub=await publicCatalogSnapshot();
  const changes=new Map();
  for(const [id,e] of pub){if(!same(personal.get(id),e))changes.set(id,e);}
  if(removeCustom)for(const id of personal.keys())if(!pub.has(id))changes.set(id,null);
  if(!changes.size){status('私人動作已與公用動作一致，無須更新；紀錄不變');return {ok:true,updated:0};}
  return await writePersonalMutations(changes);
 }catch(e){const message=errorText(e);status('還原私人動作失敗：'+message);return {ok:false,error:message};}
}


async function importBaseCatalog(rows,progress=()=>{}){
 if(!user||!isAdmin||!isReady())throw Error('請以管理員登入並等待雲端同步');
 if(!Array.isArray(rows)||rows.length!==887||new Set(rows.map(x=>x.id)).size!==887||rows.some(x=>!x.id.startsWith('fedb-')||x.externalSource?.provider!=='Free Exercise DB'))throw Error('基礎動作庫資料驗證失敗');
 if(writing||pendingShared.size||pendingPersonal.size||pendingRecords.size)throw Error('尚有同步作業，請稍後再試');
 const g=generation,uid=user.uid;writing=true;let added=0,skipped=0;
 try{
  const existing=await publicCatalogSnapshot();
  const sources=new Set([...existing.values()].filter(x=>x.externalSource?.provider==='Free Exercise DB').map(x=>x.externalSource.id));
  for(let i=0;i<rows.length;i+=50){
   if(g!==generation||user?.uid!==uid||!isAdmin)throw Error('帳號已變更，匯入中止');
   const chunk=rows.slice(i,i+50).filter(x=>!sources.has(x.externalSource.id));
   skipped+=Math.min(50,rows.length-i)-chunk.length;
   if(chunk.length){
    const count=await sdk.runTransaction(sdk.db,async tx=>{
     const refs=chunk.map(x=>sdk.doc(sdk.db,'catalog','exercises','items',x.id));
     const snaps=await Promise.all(refs.map(ref=>tx.get(ref)));
     let n=0;snaps.forEach((snap,j)=>{if(!snap.exists()){tx.set(refs[j],withoutHistory(chunk[j]));n++;}});return n;
    });
    added+=count;skipped+=chunk.length-count;
   }
   progress({added,skipped,total:rows.length});
  }
  status('Free Exercise DB 匯入完成：新增 '+added+' 筆，略過 '+skipped+' 筆');
  return {added,skipped};
 }finally{writing=false;if(pendingShared.size||pendingPersonal.size||pendingRecords.size){clearTimeout(timer);timer=setTimeout(flush,250);}}
}

window.CloudTraining={get thumbnailError(){return thumbnailError;},get thumbnailReady(){return !!user&&thumbnailReady;},getGallery:id=>user?copy(thumbnailOverrides.get(id)||emptyGallery()):emptyGallery(),mutateGallery,getLists:()=>user?copy(exerciseLists):[],mutateLists,get listsReady(){return !!user&&thumbnailReady;},importBaseCatalog,onLocalSave,flushNow:flush,syncExerciseFromPublic,inspectPublicRestore,restorePersonalFromPublic,
 get hasUser(){return !!user;},get isAdmin(){return isAdmin;},get configured(){return configured;},get favoriteScope(){return user?.uid||null;},
 get ready(){return isReady();},get recovery(){return Boolean(user&&isAdmin&&!catalogReady&&recovery.size);}
};
if(!configured){status('Firebase 尚未設定');const link=$('#cloudSetup');if(link)link.hidden=false;}
else{
 document.body.classList.add('cloud-guest');
 try{
  const v='12.19.0';
  const [{initializeApp},{getAuth,GoogleAuthProvider,signInWithPopup,signOut,onAuthStateChanged},
   {getFirestore,doc,collection,getDocsFromServer,getDocFromServer,onSnapshot,writeBatch,setDoc,runTransaction}]=await Promise.all([
   import(`https://www.gstatic.com/firebasejs/${v}/firebase-app.js`),
   import(`https://www.gstatic.com/firebasejs/${v}/firebase-auth.js`),
   import(`https://www.gstatic.com/firebasejs/${v}/firebase-firestore.js`)
  ]);
  const app=initializeApp(cfg),auth=getAuth(app),db=getFirestore(app);
  sdk={db,auth,doc,collection,getDocsFromServer,getDocFromServer,onSnapshot,writeBatch,setDoc,runTransaction};
  login.onclick=async()=>{try{status('正在選擇 Google 帳號…');const provider=new GoogleAuthProvider();provider.setCustomParameters({prompt:'select_account'});await signInWithPopup(auth,provider);}catch(e){status('登入失敗：'+errorText(e));}};
  logout.onclick=async()=>{logout.disabled=true;try{
   while(writing)await new Promise(r=>setTimeout(r,100));
   if(pendingShared.size||pendingPersonal.size||pendingRecords.size){if(!await flush())throw Error('尚有未完成寫入，請稍後重試');}
   await signOut(auth);
  }catch(e){status('登出失敗：'+errorText(e));}finally{logout.disabled=false;}};
  const publish=$('#publishCatalog');if(publish)publish.onclick=seedFromAdmin;
  onAuthStateChanged(auth,loadSession,e=>status('登入狀態異常：'+errorText(e)));
 }catch(e){status('Firebase SDK 載入失敗：'+errorText(e));}
}
