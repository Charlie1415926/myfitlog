/* CFitLog: public catalog (Firestore catalog/exercises/items, pub-*) + personal library.
 * Guests: empty library / login prompt; only their own local definitions.
 * Owner: users/{uid}/personalExercises definitions only.
 * Member: memberSharedExercises (owner-published copies) + own
 *         users/{uid}/personalExercises edits/hidden markers.
 * No static public-catalog shards and no Firestore catalog/exercises
 * reads or writes happen in this frontend. Existing Firestore catalog
 * data is left untouched. Records/lists/routines/settings paths and
 * exercise IDs are unchanged, so MCP clients reading the private
 * collections keep working; anything reading catalog/exercises sees
 * the frozen pre-retirement snapshot.
 */
const $ = q => document.querySelector(q);
const cfg = window.FIREBASE_CONFIG || {};
// Public catalog retired: no shard list is loaded any more. The asset
// files stay in the repo (Chinese sources / rollback), unreferenced.
const publicCatalogFiles = [];
let publicCatalogRequest,overlayManifestRequest,overlayBaseRequest;
const publicShardRequests=new Map();
const OVERLAY_MODE='overlay-v3';
const OVERLAY_MANIFEST='assets/catalog-storage-v3.json';
const publicRetiredError=()=>Error('公用動作庫已退役，此功能已停用；個人動作庫與訓練紀錄不受影響');
let overlayMode=false,overlayBase=new Map();
let adminDaily=false,adminManage=false,modeSwitching=false,legacyMigrationRunning=false,migrationBlocked=false;
let missingAdminIds=new Set();
function stable(v){
 if(Array.isArray(v))return v.map(stable);
 if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])]));
 return v;
}
const structurallySame=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
function normalizeDefinition(e){
 if(!e)return e;
 const row=privateDefinition(e);
 return window.StrengthApp.normalizeCatalogExercise(row);
}
function sameDefinition(a,b){return structurallySame(normalizeDefinition(a),normalizeDefinition(b));}
function overlayCatalog(base,overrides){
 const out=new Map(base);
 for(const [id,v] of overrides){if(v._cfitHidden===true)out.delete(id);else out.set(id,v);}
 return out;
}
function overlayMutation(base,id,value){
 if(value===null)return base.has(id)?{id,_cfitHidden:true}:null;
 // Personal-library copies keep their full definition (incl. localizedText)
 // and marker even when identical to the public base, so the owner's
 // trained exercises stay independent if the public catalog is retired.
 if(value._cfitPersonalCopy===true){
  const row=withoutHistory({...value,id});
  delete row._cfitHidden;delete row._cfitMissingDefinition;
  return row;
 }
 const row=privateDefinition({...value,id});
 delete row._cfitHidden;delete row._cfitMissingDefinition;
 return base.has(id)&&sameDefinition(base.get(id),row)?null:row;
}
// DB-only public view. Keep the historical full snapshot solely as a
// compatibility reference for existing private records and older MCP clients.
const dbExercise=(id,e)=>String(id).startsWith('fedb-')&&e?.externalSource?.provider==='Free Exercise DB';
const dbCatalog=base=>new Map([...base].filter(([id,e])=>dbExercise(id,e)));
const legacyCatalog=base=>new Map([...base].filter(([id,e])=>!dbExercise(id,e)));
function referencedLegacyIds(){
 const ids=new Set();
 if(user){for(const [id,h] of merged(records,pendingRecords))if(h?.length)ids.add(id);}
 else for(const [id,h] of Object.entries(localData?.records||{}))if(h?.length)ids.add(id);
 for(const folder of exerciseLists)for(const id of folder.exerciseIds)ids.add(id);
 for(const [id,g] of thumbnailOverrides)if(g.images?.length||g.cover||g.hiddenSystem?.length)ids.add(id);
 return ids;
}
function visibleBase(raw){
 const out=dbCatalog(raw),refs=referencedLegacyIds();
 for(const [id,e] of legacyCatalog(raw))if(refs.has(id))out.set(id,e);
 return out;
}
// Private member sharing: definitions the admin publishes to
// memberSharedExercises for one designated member. Firestore rules restrict
// reads to the admin and that member; guests never request this collection
// and other signed-in accounts get permission-denied (handled silently).
// Definitions only: the member's records/settings/personalExercises are
// never written by sharing, and her own edits/hidden markers win.
let memberShared=new Map();
// Shared rows are normally legacy custom exercises. The owner's personal
// copies of public-DB exercises (marked _cfitPersonalCopy) are also shared
// so the member keeps full definitions if the public catalog is retired.
const sharedVisible=(id,e)=>!dbExercise(id,e)||e?._cfitPersonalCopy===true;
function memberSharedBase(base){
 const out=new Map(base);
 for(const [id,e] of memberShared)if(sharedVisible(id,e))out.set(id,e);
 return out;
}
const validDefinition=e=>typeof e?.name==='string'&&!!e.name.trim();
function personalCatalog(rows){
 const out=new Map();
 for(const [id,e] of rows)if(e?._cfitHidden!==true&&validDefinition(e))out.set(id,e);
 return out;
}
function effectivePersonalCatalog(){
 const rows=merged(personal,pendingPersonal);
 if(ownerWorkspace())return personalCatalog(rows);
 // Member: owner-published shared copies underneath, her own full
 // definitions/edits on top, her hidden markers remove either layer.
 const out=new Map();
 const coveredByLibrary=new Set(acceptedLibraryExerciseIds());
 for(const [id,e] of memberShared)
  if(!coveredByLibrary.has(id)&&sharedVisible(id,e)&&validDefinition(e)&&rows.get(id)?._cfitHidden!==true)out.set(id,e);
 for(const [id,e] of rows){
  if(e?._cfitHidden===true)out.delete(id);
  else if(validDefinition(e))out.set(id,e);
 }
 return out;
}
function getOverlayManifest(){return Promise.reject(publicRetiredError());}
async function getOverlayBase(){throw publicRetiredError();}
const adminEmail = String(window.FIREBASE_ADMIN_EMAIL || '').trim().toLowerCase();
// Website membership entitlement: verified Google accounts only. No raw VIP email in the public bundle.
// This controls website quotas, not Firebase authorization or MCP access.
const vipIdentityDigests=new Set(['10406defa14201d3320cecaf556b803198b5990b85f66d1024e5ff004ff62d5a']);
// VIP granted by the owner to specific verified accounts, bound by Firebase UID.
const vipUids=new Set(['vFew2PCQf8Q45GIO27QPs3PC4w92']);
const vvipIdentityDigests=new Set(['f4eb8ee25cf7890ff3b81e2949e40f98a57cfae524b34b619609c010e7c28f7c']);
const verifiedGoogle=u=>Boolean(u?.emailVerified===true&&u.providerData?.some(p=>p.providerId==='google.com'));
const ownerAccount=u=>verifiedGoogle(u)&&String(u.email||'').trim().toLowerCase()===adminEmail;
async function verifiedTier(u){
 // UID grant: the Firebase-authenticated UID itself is the identity, so it
 // does not depend on the Google provider/email-verified flags.
 if(u?.uid&&vipUids.has(u.uid))return 'vip';
 if(!verifiedGoogle(u))return null;
 try{
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('cfitlog-vip-v1:'+String(u.email||'').trim().toLowerCase()));
  const hex=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  return vvipIdentityDigests.has(hex)?'vvip':vipIdentityDigests.has(hex)||vipUids.has(u.uid)?'vip':null;
 }catch{return null;}
}
let authenticatedUser=null,memberVip=false,memberVvip=false,quotaBase=null,localReady=false,localData=null,repairingPublic=false,ownerLegacySeparated=false;
const separationMarker='catalog-separation-v1',systemListId='cfit-system-created-exercises';
const accountMode=()=>!user?'guest':adminManage?'admin':isAdmin||memberVvip?'vvip':memberVip?'vip':'member';
const ownerWorkspace=()=>isAdmin&&Boolean(user);
const canManagePublic=()=>adminManage&&isAdmin&&Boolean(user);
const exerciseLimit=()=>{const m=accountMode();return m==='vvip'||m==='admin'?Infinity:m==='vip'?100:20;};
const listLimit=()=>{const m=accountMode();return m==='vvip'||m==='admin'?Infinity:m==='vip'?25:5;};
function ownerPublicBase(){return new Map();}
function ownerPrivateBase(){return new Map();}
function ownerCatalog(){return personalCatalog(merged(personal,pendingPersonal));}
const writesPublic=id=>canManagePublic()&&String(id).startsWith('pub-');
function currentPrivateBase(){return new Map();}
function hasOwnerPrivate(id){return ownerWorkspace()&&merged(personal,pendingPersonal).has(id);}
function displayedDefinition(id,e){return e;}

const localScope=()=>'guest';
const localKey=()=> 'cfitlog-local-v1:'+localScope();
const emptyLocal=()=>({version:1,definitions:{},records:{},settings:{}});
function readLocal(){
 const raw=localStorage.getItem(localKey());
 if(!raw)return emptyLocal();
 const data=JSON.parse(raw);
 if(data?.version!==1||!data.definitions||!data.records||!data.settings)throw Error('本機資料格式異常，已暫停寫入以保護原資料');
 return data;
}
function storeLocal(data){localStorage.setItem(localKey(),JSON.stringify(data));localData=data;}
function localCatalog(){return personalCatalog(new Map(Object.entries(localData?.definitions||{})));}
function ownCatalog(){if(canManagePublic())return new Map([...shared].filter(([id])=>String(id).startsWith('pub-')));const own=!user?localCatalog():isAdmin?ownerCatalog():effectivePersonalCatalog();const out=new Map(shared);for(const [id,e] of own)out.set(id,mergedWithBase(id,e));for(const [id,e] of acceptedSharedExerciseMap())out.set(id,e);return out;}
// Referenced IDs without a definition (records/lists/routines/workout)
// resolve to a placeholder so history and plans never break; the
// placeholder is display-only and never written back as a definition.
// Legacy excel-* definitions were retired with the old public library;
// history records referencing them resolve name/muscles from this map.
// Legacy excel-* records alias to the equivalent exercise in the member's
// library when present, so history continues on one exercise.
const legacyExcelAlias={'excel-41':'fedb-Barbell_Squat','excel-50':'fedb-Leg_Press','excel-53':'fedb-Lying_Leg_Curls','excel-54':'fedb-Barbell_Bench_Press_-_Medium_Grip','excel-77':'fedb-Smith_Machine_Overhead_Shoulder_Press'};
const legacyExcelFallback={"excel-10":["側躺啞鈴前平舉","前三角肌"],"excel-11":["分腿蹲(大腿前側)","股四頭肌、臀肌、臀大肌"],"excel-12":["分腿蹲+Cable(大腿前側)","股四頭肌、臀肌、臀大肌"],"excel-13":["北歐腿後肌彎舉","腿後肌群"],"excel-14":["半跪滑台內收肌訓練","內收肌群"],"excel-15":["反向北歐式彎舉(Cable 輔助版)","股四頭肌"],"excel-16":["反向捲腹","腹直肌、腹直肌下段、腹橫肌"],"excel-17":["反向捲腹＋骨盆抬舉","腹直肌、腹直肌下段、腹橫肌、骨盆後傾控制"],"excel-18":["反手肩推","前三角肌"],"excel-19":["坐姿啞鈴肩推","三角肌／肩部、前三角肌、中三角肌"],"excel-20":["可調式仰臥起坐椅核心訓練","腹直肌"],"excel-21":["史密斯臥推","胸大肌"],"excel-22":["反向哈克深蹲","股四頭肌、臀肌、臀大肌"],"excel-23":["線性哈克深蹲_小腿拉伸","腓腸肌、比目魚肌"],"excel-24":["哥本哈根側向核心","腹斜肌、髖內收肌"],"excel-25":["啞鈴坐姿過頭三頭屈伸","肱三頭肌"],"excel-26":["啞鈴側平舉","中三角肌"],"excel-27":["單手繩索三頭肌下拉","肱三頭肌"],"excel-28":["單腳板凳臀橋","臀肌、臀大肌"],"excel-29":["單腳腿部伸展機","股四頭肌"],"excel-3":["Cable上肩划船","中三角肌、上斜方肌"],"excel-30":["單腳腿部伸展機(腳掌外八練內側)","股四頭肌、偏股內側肌"],"excel-31":["坐姿滑輪下拉","背闊肌、大圓肌"],"excel-32":["坐姿Cable滑輪划船","斜方肌／上背、背闊肌、菱形肌"],"excel-33":["坐姿腿彎曲機","腿後肌群"],"excel-34":["輔助引體向上（減重機）","背闊肌"],"excel-35":["保加利亞分腿蹲(後腳抬高蹲)","臀肌、股四頭肌、臀大肌"],"excel-36":["戰繩","三角肌／肩部、斜方肌／上背、腹直肌、肩膀、上背、核心穩定、心肺"],"excel-37":["捲腹核心訓練","腹直肌"],"excel-38":["斜板反向捲腹接雨刷","腹直肌下段、腹橫肌、腹斜肌"],"excel-39":["斜槓伏地挺身","胸大肌"],"excel-4":["Cable過頭三頭屈伸","肱三頭肌"],"excel-40":["板凳抬腳臀橋","臀肌、臀大肌"],"excel-41":["槓鈴深蹲","臀肌、股四頭肌、臀大肌"],"excel-42":["啞鈴深蹲","臀肌、股四頭肌、臀大肌"],"excel-43":["硬舉","臀肌、腿後肌群、臀大肌"],"excel-44":["繩索三頭肌下拉","肱三頭肌"],"excel-45":["繩索過頭三頭肌伸展","肱三頭肌"],"excel-46":["羅馬椅髖伸展","臀肌、腿後肌群、臀大肌"],"excel-47":["羅馬椅側彎","腹斜肌、腹外斜肌、腹內斜肌、腰方肌"],"excel-48":["腳放板凳平板撐","腹直肌、腹橫肌、核心抗伸展"],"excel-49":["腹肌訓練機","腹直肌"],"excel-5":["Single Leg RDL","臀肌、腿後肌群、臀大肌"],"excel-50":["45度腿推機(寬踩位)","股四頭肌"],"excel-51":["腿部伸展機","股四頭肌"],"excel-52":["臀中肌外展機","臀中肌、臀小肌"],"excel-53":["臥姿腿部彎曲機","腿後肌群"],"excel-54":["自由槓鈴臥推","胸大肌"],"excel-55":["跪姿腿後勾機(單腳)","腿後肌群"],"excel-56":["雙手持啞鈴弓箭步行走","股四頭肌、臀大肌"],"excel-57":["高滑輪弓箭步旋轉髖鉸鍊","臀大肌、腿後肌群"],"excel-58":["龜背划船","中下斜方肌、菱形肌、闊背肌"],"excel-59":["斜 15 度啞鈴胸推","胸大肌上束"],"excel-6":["下斜板反向捲腹","腹直肌、腹直肌下段、腹橫肌"],"excel-60":["Cable 單手划船","闊背肌、中下斜方肌、菱形肌"],"excel-61":["單手中三角啞鈴側平舉","三角肌中束"],"excel-62":["45 度斜板啞鈴二頭彎舉＋站立二頭彎舉","肱二頭肌"],"excel-63":["平板啞鈴臥推","胸大肌"],"excel-64":["Cable 中立握下拉","闊背肌、圓背肌"],"excel-65":["15 度上斜啞鈴飛鳥","胸大肌、胸大肌上束"],"excel-66":["75 度斜板站姿二頭彎舉遞減組","肱二頭肌"],"excel-67":["坐姿 75 度 Cable 夾胸","胸大肌上束"],"excel-68":["弓箭步地雷管推舉","胸大肌、三角肌／肩部、前三角肌"],"excel-69":["半跪姿 Cable 斜上拉","腹斜肌、腹直肌、腹橫肌、豎脊肌"],"excel-7":["丟藥球","股四頭肌、臀肌、腹直肌、腹斜肌、三角肌／肩部、核心爆發力、核心旋轉、肩背協調"],"excel-70":["扶椅 Cable 單腳 RDL 髖旋轉","臀肌、髖外展肌、臀大肌、臀中肌"],"excel-71":["弓箭步背對 Cable 二頭彎舉","肱二頭肌"],"excel-72":["啞鈴原地分腿蹲","臀大肌、股四頭肌"],"excel-73":["上斜椅啞鈴划船","斜方肌／上背、背闊肌、闊背肌、菱形肌、中下斜方肌"],"excel-74":["坐姿上斜胸推機","胸大肌上束、前三角肌"],"excel-75":["上斜椅俯臥 Y Raise","下斜方肌、前鋸肌"],"excel-76":["站姿 Cable 二頭彎舉","肱二頭肌"],"excel-77":["史密斯槓鈴肩推","三角肌／肩部、前三角肌"],"excel-78":["站姿啞鈴飛鳥","前三角肌"],"excel-79":["坐姿俯身啞鈴反向飛鳥","後三角肌"],"excel-8":["低滑輪單腳髖鉸鍊／偏臀部版 Cable 單腳 RDL","臀大肌、腿後肌群"],"excel-80":["伏地挺身","胸大肌、肱三頭肌、前三角肌"],"excel-81":["啞鈴臥推","胸大肌"],"excel-82":["壺鈴擺盪","臀肌、腿後肌群、臀大肌、腿後肌"],"excel-83":["高位背下拉訓練機","闊背肌"],"excel-9":["側臥髖外展","髖外展肌、臀中肌"]};
let fedbFallback=null,fedbFallbackLoading=false;
function loadFedbFallback(){
 if(fedbFallback||fedbFallbackLoading)return;fedbFallbackLoading=true;
 fetch(new URL('assets/fedb-app-catalog.json',import.meta.url),{credentials:'omit'})
  .then(r=>r.ok?r.json():[]).then(rows=>{fedbFallback=new Map((Array.isArray(rows)?rows:[]).map(e=>[e.id,e]));refresh();})
  .catch(()=>{fedbFallback=new Map();});
}
function withReferencedPlaceholders(base){
 const refs=new Map();
 const add=(id,name)=>{if(!validThumbnailId(id)||base.has(id))return;const n=typeof name==='string'&&name.trim()?name.trim():'';if(!refs.has(id))refs.set(id,n||id);else if(refs.get(id)===id&&n)refs.set(id,n);};
 if(user){for(const [id,h] of merged(records,pendingRecords))if(h?.length)add(id);}
 else if(localReady){for(const [id,h] of Object.entries(localData?.records||{}))if(h?.length)add(id);}
 for(const folder of exerciseLists)for(const id of folder.exerciseIds||[])add(id);
 for(const plan of routinePlans)for(const item of plan.items||[])add(item.exerciseId,item.nameSnapshot);
 for(const item of workoutSession?.items||[])add(item.exerciseId,item.name);
 const hidden=id=>user?merged(personal,pendingPersonal).get(id)?._cfitHidden===true:localData?.definitions?.[id]?._cfitHidden===true;
 const out=new Map(base);
 for(const [id,name] of refs){
  if(hidden(id))continue;
  if(legacyExcelAlias[id]&&base.has(legacyExcelAlias[id]))continue;
  const fb=String(id).startsWith('fedb-')?fedbFallback?.get(id):null;
  const legacy=legacyExcelFallback[id];
  if(String(id).startsWith('fedb-')&&!fedbFallback)loadFedbFallback();
  out.set(id,fb?{...copy(fb),id,_cfitMissingDefinition:true}:legacy?{id,name:legacy[0]||name,primary:legacy[1]||'',_cfitMissingDefinition:true,large:'',detail:'',secondary:'',description:'',primaryMuscles:[],secondaryMuscles:[],equipments:[]}:{id,name,nameEn:String(id).startsWith('fedb-')?String(id).slice(5).replace(/_/g,' '):name,externalSource:String(id).startsWith('fedb-')?{provider:'Free Exercise DB',id:String(id).slice(5)}:undefined,_cfitMissingDefinition:true,large:'',detail:'',primary:'',secondary:'',description:'',primaryMuscles:[],secondaryMuscles:[],equipments:[]});
 }
 return out;
}
function currentCatalog(){return withReferencedPlaceholders(ownCatalog());}
function customIds(catalog=currentCatalog()){
 return [...catalog].filter(([id,e])=>{
  if(e?._cfitMissingDefinition||e?._cfitShared)return false;
  // Marked shared copies appear in her 新增動作 folder (no quota cost).
  if(memberShared.has(id))return memberShared.get(id)?._cfitPersonalCopy===true||e?._cfitPersonalCopy===true;
  if(String(id).startsWith('pub-'))return false;
  if(ownerWorkspace())return e?._cfitPersonalCopy===true||!dbExercise(id,e);
  if(!user)return !String(id).startsWith('pub-');
  // Member own creations count; inherited fedb snapshot copies do not.
  return e?._cfitPersonalCopy===true||!dbExercise(id,e);
 }).map(([id])=>id);
}
function customCount(catalog=currentCatalog()){return customIds(catalog)?.length??null;}
// Quota counts only her own created exercises: shared definitions (incl.
// marked personal copies in the folder) never consume her 20/100 quota.
function quotaCount(catalog=currentCatalog()){
 const ids=customIds(catalog);if(!ids)return null;
 return ids.filter(id=>!memberShared.has(id)).length;
}
function visibleFolderRows(lists){
 return lists.filter(x=>!(x.name==='新增動作'&&!x.exerciseIds.length));
}
function orderedFolderIds(lists,preference=[]){
 const original=[...visibleFolderRows(lists).map(x=>x.id),systemListId],valid=new Set(original);
 return [...new Set([...preference.filter(id=>valid.has(id)),...original])];
}
function visibleLists(){
 if(canManagePublic())return [];
 const ids=customIds()||[];
 const rows=visibleFolderRows(exerciseLists).map(x=>({...x,legacyName:x.name==='新增動作'}));
 rows.push({id:systemListId,name:startupT('新增動作','Created exercises'),icon:'brand',exerciseIds:ids,system:true});
 const byId=new Map(rows.map(x=>[x.id,x]));
 return orderedFolderIds(exerciseLists,folderOrder).map(id=>byId.get(id));
}
function quotaAllows(next,before=currentCatalog()){
 if(!Number.isFinite(exerciseLimit()))return true;
 const oldCount=quotaCount(before),newCount=quotaCount(next);
 return oldCount!==null&&newCount!==null&&newCount<=Math.max(exerciseLimit(),oldCount);
}
function quotaInfo(){return {count:quotaCount(),limit:exerciseLimit()};}
async function privateSettingTransaction(ref,settingId,operation){
 if(user)return sdk.runTransaction(sdk.db,operation);
 const g=generation,k=localKey(),before=readLocal();let written=false,value;
 const result=await operation({get:async()=>({data:()=>copy(before.settings[settingId]??null)}),set:(_ref,val)=>{written=true;value=copy(val);}});
 if(g!==generation||user||k!==localKey())throw Error('帳號已變更');
 if(written){const latest=readLocal();if(!structurallySame(latest.settings[settingId],before.settings[settingId]))throw Error('本機設定已更新，請重試');latest.settings[settingId]=value;storeLocal(latest);}
 return result;
}
function saveLocal(){
 if(!localReady)return false;
 const next=readLocal(),live=new Map(window.StrengthApp.getExercises().map(e=>[key(e),e]));
 if(!structurallySame(next.definitions,localData.definitions)||!structurallySame(next.records,localData.records))throw Error('其他分頁已修改本機資料，請重新整理後再儲存');
 if(!quotaAllows(live))throw Error('自建動作已達 '+exerciseLimit()+' 個上限');
 const prior=localCatalog(),definitions=new Map(Object.entries(next.definitions));
 for(const [id,e] of live){
  if(!e?._cfitMissingDefinition&&!sameDefinition(prior.get(id),e)){
   const value=overlayMutation(shared,id,e);if(value===null)definitions.delete(id);else definitions.set(id,value);
  }
  const history=ownHistory(e),old=localData.records[id]||[];
  if(!structurallySame(history,old)){if(history.length)next.records[id]=history;else delete next.records[id];}
 }
 for(const id of prior.keys())if(!live.has(id)){const value=overlayMutation(shared,id,null);if(value===null)definitions.delete(id);else definitions.set(id,value);}
 next.definitions=Object.fromEntries(definitions);storeLocal(next);
 status(startupT('已儲存於此裝置','Saved on this device'));return true;
}
const configured = Boolean(cfg.apiKey && cfg.projectId && cfg.appId && cfg.authDomain);
const login = $('#googleLogin'), logout = $('#googleLogout');
const cloudUser = $('#cloudUser'), cloudStatus = $('#cloudStatus'), cloudBusy = $('#cloudBusy');
const status = s => { if(cloudStatus)cloudStatus.textContent=s; };
const copy = x => JSON.parse(JSON.stringify(x));
const key = x => String(x.id);
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
let sdk=null,user=null,isAdmin=false,catalogReady=false,publicLoaded=false;
let authPhase='connecting',guestCatalogError=false,authProblem='',loginInProgress=false;
let loginDiagnostic={phase:'idle',code:null};
const startupT=(zh,en)=>document.documentElement?.lang==='en'?en:zh;
function guestStatus(){
 const catalog=guestCatalogError?startupT('本機資料讀取失敗，請重新整理。','Local data unavailable. Reload to retry.'):
  publicLoaded?startupT('訪客模式：登入後顯示你的個人動作庫；本機資料僅儲存在此裝置。','Guest mode: sign in to see your personal library. Local data stays on this device.'):
  startupT('正在載入本機資料…','Loading local data…');
 const auth=authPhase==='ready'?'':authPhase==='failed'?startupT(' Google 登入服務無法連線，請重新連線。',' Google sign-in unavailable. Reconnect to retry.'):
  authPhase==='timeout'?startupT(' Google 登入連線較慢，可稍後重試。',' Google sign-in is taking longer than expected. Retry shortly.'):
  startupT(' 正在確認登入服務…',' Checking sign-in service…');
 return loginInProgress?catalog+startupT(' 等待 Google 授權結果…',' Waiting for Google authorization…'):catalog+auth;
}
let shared=new Map(),personal=new Map(),records=new Map(),recovery=new Map();
// Settings-page public-library update: one manual re-read, diffed against
// the loaded catalog. Retained ids are public exercises that disappeared
// from the catalog; their last confirmed row stays usable so history,
// lists and routines never lose the definition.
let publicUpdatePromise=null,publicCatalogCheckedAt=null,publicCatalogTotal=null,publicUpdateResult=null,publicUpdateError='';
const retainedPublicIds=new Set();
let personalLoaded=false,recordsLoaded=false;
// Server-confirmed settings are scoped to the current auth generation.
let confirmedSettings=null;
let unsubs=[],generation=0,pendingShared=new Map(),pendingPersonal=new Map(),pendingRecords=new Map();
let timer=null,writing=false,lastError=null,migrating=false;
let recordBaselines=new Map(),lastPresented=null,lastPresentationContext=null;
const perf={publicShardFetches:0,publicShardReuses:0,serverReadsRequested:0,listenerSnapshots:0,listenerDocumentsChanged:0,duplicateRendersSkipped:0,renders:0,recordTransactionAttempts:0};
const metrics=()=>({...perf,mode:!user?'guest':isAdmin?(adminDaily?'admin-daily':'admin-manage'):overlayMode?'overlay-v3':'snapshot-v2',pendingRecords:pendingRecords.size,authPhase,loginPhase:loginDiagnostic.phase,loginCode:loginDiagnostic.code});
function serverDoc(ref){perf.serverReadsRequested++;return sdk.getDocFromServer(ref);}
function serverDocs(ref){perf.serverReadsRequested++;return sdk.getDocsFromServer(ref);}
// A server snapshot may follow ignored cache or local-write snapshots. Reconcile
// the full first confirmed snapshot (and after skips), otherwise use docChanges.
function confirmedSnapshotMap(onConfirmed){
 let initial=true,full=true;
 return snap=>{
  if(snap.metadata?.fromCache||snap.metadata?.hasPendingWrites){full=true;return;}
  perf.listenerSnapshots++;
  let changes;
  if(full||typeof snap.docChanges!=='function'){
   changes=snap.docs.map(doc=>({type:'added',doc}));
   onConfirmed(changes,true,initial,snap);
  }else{
   changes=snap.docChanges();
   onConfirmed(changes,false,initial,snap);
  }
  perf.listenerDocumentsChanged+=changes.length;
  initial=false;full=false;
 };
}
function patchSnapshotMap(current,changes,full,decode){
 if(!full){
  let next=current;
  for(const {type,doc} of changes){
   if(type==='removed'){
    if(next.has(doc.id)){if(next===current)next=new Map(current);next.delete(doc.id);}
   }else{
    const value=decode(doc);
    if(!next.has(doc.id)||!structurallySame(value,next.get(doc.id))){if(next===current)next=new Map(current);next.set(doc.id,value);}
   }
  }
  return {next,changed:next!==current};
 }
 const next=new Map(changes.filter(c=>c.type!=='removed').map(({doc})=>[doc.id,decode(doc)]));
 const changed=next.size!==current.size||[...next].some(([id,v])=>!current.has(id)||!structurallySame(v,current.get(id)));
 return {next:changed?next:current,changed};
}
const ownHistory=e=>Array.isArray(e.history)?copy(e.history):[];
function withoutHistory(e){const out=copy(e);delete out.history;delete out.rpe;return out;}
// Public photos are not part of a member-specific definition or its equality check.
function privateDefinition(e){const out=withoutHistory(e);delete out.publicGallery;delete out.localizedText;return out;}
function isReady(){if(!user)return localReady;return Boolean(user&&!migrationBlocked&&!legacyMigrationRunning&&recordsLoaded&&personalLoaded);}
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
 if(/^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(value))return value;
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:'';}catch{return '';}
}
// Public gallery lives only on the canonical DB exercise document. Revisions
// use the same public publish mechanism as the exercise definition.
const publicGalleryLimit=10;
const validGalleryImageId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(id);
function normalizePublicGallery(data){
 const images=Array.isArray(data?.images)?data.images.slice(0,publicGalleryLimit).map(x=>({id:x?.id,url:safeThumbnail(x?.url)})).filter(x=>validGalleryImageId(x.id)&&x.id!=='thumbnail'&&x.url):[];
 const unique=[...new Map(images.map(x=>[x.id,x])).values()];
 const cover=unique.some(x=>'public:'+x.id===data?.cover)?data.cover:'';
 return {images:unique,cover};
}
function publicCatalogRow(id){
 // Localized text / gallery now resolve from the personal or shared
 // copy itself; the retired public catalog is never consulted.
 const row=ownCatalog().get(id);
 return dbExercise(id,row)?row:null;
}
function getPublicGallery(id){
 const row=publicCatalogRow(id);
 return row?normalizePublicGallery(row.publicGallery):{images:[],cover:''};
}
function canonicalExerciseLocale(code){
 if(typeof code!=='string'||code.length>35||!/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(code))return '';
 try{return Intl.getCanonicalLocales(code)[0]||'';}catch{return '';}
}
function normalizeLocalizedText(data){
 const entries=[];
 for(const [code,fields] of Object.entries(data||{})){
  if(canonicalExerciseLocale(code)!==code||!fields||typeof fields!=='object'||Array.isArray(fields))continue;
  const value={};
  if(typeof fields.name==='string'&&fields.name.trim()&&fields.name.length<=160)value.name=fields.name;
  if(typeof fields.description==='string'&&fields.description.length<=20000)value.description=fields.description;
  if(Object.keys(value).length)entries.push([code,value]);
 }
 return Object.fromEntries(entries);
}
function getPublicText(id){
 const row=publicCatalogRow(id);
 return row?{name:row.name,description:row.description||'',translations:normalizeLocalizedText(row.localizedText)}:null;
}
function applyLocalizedText(old,request){
 const prior=normalizeLocalizedText(old);
 if(!request)return prior;
 if(!structurallySame(prior,request.expected))throw Error('其他裝置已修改語言內容，請重新開啟');
 if(!request.changes||typeof request.changes!=='object'||Array.isArray(request.changes))throw Error('語言資料格式錯誤');
 const next={...prior};
 for(const [code,fields] of Object.entries(request.changes)){
  if(canonicalExerciseLocale(code)!==code||!fields||typeof fields!=='object'||Array.isArray(fields))throw Error('語言代碼錯誤');
  const value={...(Object.hasOwn(next,code)?next[code]:{})};
  for(const [field,raw] of Object.entries(fields)){
   if(!['name','description'].includes(field)||typeof raw!=='string')throw Error('語言欄位格式錯誤');
   const text=raw.trim();
   if((field==='name'&&(!text||text.length>160))||(field==='description'&&text.length>20000))throw Error('動作名稱或說明長度不符合限制');
   value[field]=text;
  }
  next[code]=value;
 }
 if(Object.keys(next).length>30)throw Error('每個動作最多支援 30 種語言內容');
 return next;
}
async function mutatePublicGallery(id,operation){
 if(!validThumbnailId(id)||!writesPublic(id))throw Error('只有管理員模式能發布公用動作圖片');
 const row=await publicTransaction(async(tx,check)=>{
  const ref=sdk.doc(sdk.db,'catalog','exercises','items',id),snap=await tx.get(ref);
  check();
  if(!snap.exists()||!dbExercise(id,snap.data()))throw Error('此動作不在公用庫');
  const old=snap.data(),gallery=normalizePublicGallery(old.publicGallery);
  if(operation.type==='add'){
   const url=safeThumbnail(operation.url);
   if(!validGalleryImageId(operation.id)||operation.id==='thumbnail'||!url)throw Error('圖片格式或識別碼無效');
   if(gallery.images.length>=publicGalleryLimit)throw Error('每個公用動作最多新增 10 張圖片');
   if(gallery.images.some(x=>x.id===operation.id))throw Error('圖片已存在');
   gallery.images.push({id:operation.id,url});
  }else if(operation.type==='cover'){
   if(!gallery.images.some(x=>'public:'+x.id===operation.cover))throw Error('公用圖片不存在');
   gallery.cover=operation.cover;
  }else if(operation.type==='delete'){
   if(!gallery.images.some(x=>x.id===operation.id))throw Error('公用圖片不存在');
   gallery.images=gallery.images.filter(x=>x.id!==operation.id);
   if(gallery.cover==='public:'+operation.id)gallery.cover='';
  }else throw Error('未知公用圖片操作');
  // Keep the resulting exercise comfortably below Firestore's document limit.
  const next={...old,id,publicGallery:gallery};
  if(new TextEncoder().encode(JSON.stringify(next)).length>850000)throw Error('公用圖片容量已滿，請使用較小的圖片');
  tx.set(ref,{publicGallery:gallery},{merge:true});
  tx.set(sdk.doc(sdk.db,'catalog','exercises'),{exerciseRevisions:{[id]:crypto.randomUUID()}},{merge:true});
  return next;
 });
 shared.set(id,row);refresh();
}
let thumbnailError='';
const galleryLimit=()=>{if(ownerAccount(authenticatedUser))return Infinity;const m=accountMode();return m==='vip'||m==='vvip'?10:5;};
const systemGalleryKeys=['system:start','system:end','system:combined'];
const emptyGallery=()=>({images:[],cover:'',hiddenSystem:[]});
const listDocId='exercise-lists-v1',listIcons=['arm','core','leg','yoga','brand'];
let exerciseLists=[],folderOrder=[];
// Private planned routines: the same per-account settings storage and confirmed
// snapshot listener as personal lists. No history/records/catalog writes.
const routineDocId='workout-routines-v1';
let routinePlans=[],routineError='';
const routineLimit=()=>{const m=accountMode();return m==='vvip'||m==='admin'?Infinity:m==='vip'?25:5;};
function decodeRoutines(value){
 try{return {plans:window.CFitRoutineModel.read(value),error:''};}
 catch(e){return {plans:[],error:e?.message||'課表資料讀取失敗'};}
}
function applyRoutineState(value){
 const next=value||{plans:[],error:''};
 const changed=!same(routinePlans,next.plans)||routineError!==next.error;
 routinePlans=next.plans;routineError=next.error;
 if(changed)window.StrengthApp?.refreshRoutines?.();
}
function routinesReady(){return !canManagePublic()&&isReady()&&thumbnailReady&&!routineError;}
async function mutateRoutines(operation){
 if(!routinesReady())throw Error(routineError||'請等待私人課表同步完成');
 const uid=user?.uid,g=generation,ref=user?sdk.doc(sdk.db,'users',uid,'settings',routineDocId):null;
 const active=()=>g===generation&&user?.uid===uid&&!canManagePublic();
 const next=await privateSettingTransaction(ref,routineDocId,async tx=>{
  if(!active())throw Error('帳號已變更');
  const snap=await tx.get(ref);
  if(!active())throw Error('帳號已變更');
  const value=window.CFitRoutineModel.apply(snap.data(),operation,{limit:routineLimit()});
  if(new TextEncoder().encode(JSON.stringify(value)).length>750000)throw Error('課表資料已達容量上限');
  tx.set(ref,value);
  return value;
 });
 if(!active())throw Error('帳號已變更');
 applyRoutineState(decodeRoutines(next));
 window.StrengthApp?.refreshRoutines?.();if(typeof scheduleShareSync==='function')scheduleShareSync();
}

const validListId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(id);
// Active workouts use the existing private settings and record documents.
const workoutSessionDocId='active-workout-routine-v1';
let workoutSession=null,workoutSessionError='';
function decodeWorkout(value){
 try{return {session:window.CFitWorkoutSession.read(value),error:''};}
 catch(e){return {session:null,error:e?.message||'訓練進度讀取失敗'};}
}
function applyWorkoutState(value){
 const next=value||{session:null,error:''};
 const changed=!same(workoutSession,next.session)||workoutSessionError!==next.error;
 workoutSession=next.session;workoutSessionError=next.error;
 if(changed)window.StrengthApp?.refreshRoutines?.();
}
function workoutSessionReady(){return routinesReady()&&!workoutSessionError&&!modeSwitching;}
function workoutPlan(data,operation){
 const plan=window.CFitRoutineModel.read(data).find(p=>p.id===operation.planId);
 if(!plan||plan.revision!==operation.revision)throw Error('課表已變更，請重新開啟');
 return plan;
}
function workoutSize(value,limit){if(new TextEncoder().encode(JSON.stringify(value)).length>limit)throw Error('資料已達儲存容量上限，未覆蓋原紀錄');}
async function mutateWorkoutSession(operation){
 if(!workoutSessionReady()||repairingPublic)throw Error(workoutSessionError||'請等待私人資料同步完成');
 const W=window.CFitWorkoutSession,g=generation,uid=user?.uid,k=localKey(),now=new Date().toISOString();
 const active=()=>g===generation&&user?.uid===uid&&k===localKey()&&!canManagePublic();
 if(writing)throw Error('前一筆資料正在同步，請稍後重試');
 if(user&&(pendingShared.size||pendingPersonal.size||pendingRecords.size)&&!await flush())throw Error('前一筆資料尚未同步，請稍後重試');
 if(!active()||!workoutSessionReady()||writing||repairingPublic||pendingShared.size||pendingPersonal.size||pendingRecords.size)throw Error('帳號或同步狀態已變更');
 function prepare(value,plan){const result=W.apply(value,operation,{plan,now});workoutSize(result.session,750000);return result;}
 function newHistory(history,result){
  if(!currentCatalog().has(result.exerciseId))throw Error('動作已不在目前動作庫，請跳過本組；歷史紀錄不受影響');
  const rows=W.append(history,result.record);workoutSize({history:rows},900000);return rows;
 }
 if(!user){
  const next=readLocal(),plan=operation.type==='start'?workoutPlan(next.settings[routineDocId],operation):null;
  const result=prepare(next.settings[workoutSessionDocId],plan);
  if(result.record){const id=result.exerciseId;Object.defineProperty(next.records,id,{value:newHistory(Object.hasOwn(next.records,id)?next.records[id]:[],result),enumerable:true,writable:true,configurable:true});}
  if(result.changed){next.settings[workoutSessionDocId]=result.session;storeLocal(next);}else localData=next;
  applyWorkoutState(decodeWorkout(result.session));refresh();return copy(result.session);
 }
 writing=true;
 const sessionRef=sdk.doc(sdk.db,'users',uid,'settings',workoutSessionDocId),observed=new Map(records);
 try{
  const committed=await sdk.runTransaction(sdk.db,async tx=>{
   if(!active())throw Error('帳號已變更');
   const snap=await tx.get(sessionRef);
   let plan=null;
   if(operation.type==='start'&&operation.sharedItemId){
    const item=acceptedSharedItems().find(x=>x.id===operation.sharedItemId&&x.type==='routine');
    if(!item||item.payload?.plan?.revision!==operation.revision)throw Error('分享課表已變更，請重新開啟');
    plan=copy(item.payload.plan);
   }else if(operation.type==='start'){
    plan=workoutPlan((await tx.get(sdk.doc(sdk.db,'users',uid,'settings',routineDocId))).data(),operation);
   }
   if(!active())throw Error('帳號已變更');
   const result=prepare(snap.data(),plan);
   let history=null;
   if(result.record){
    const ref=sdk.doc(sdk.db,'users',uid,'records',result.exerciseId),old=await tx.get(ref);
    if(!active())throw Error('帳號已變更');
    history=newHistory(old.exists()?old.data()?.history:[],result);
    tx.set(ref,{history},{merge:true});
   }
   if(result.changed)tx.set(sessionRef,result.session);
   return {result,history};
  });
  if(!active())throw Error('帳號已變更');
  const {result,history}=committed;
  if(history&&records.get(result.exerciseId)===observed.get(result.exerciseId))records.set(result.exerciseId,history);
  // Don't regress a newer same-session server listener snapshot.
  if(workoutSession?.id!==result.session.id||workoutSession.results.length<=result.session.results.length&&!(workoutSession.status==='finished'&&result.session.status==='active'))applyWorkoutState(decodeWorkout(result.session));
  refresh();return copy(workoutSession||result.session);
 }finally{
  if(active()){writing=false;if(pendingShared.size||pendingPersonal.size||pendingRecords.size){clearTimeout(timer);timer=setTimeout(flush,250);}}
 }
}
function normalizeLists(data){
 const rows=Array.isArray(data?.lists)?data.lists:[];
 return [...new Map(rows.filter(x=>validListId(x?.id)&&typeof x.name==='string'&&x.name.trim())
   .map(x=>[x.id,{id:x.id,name:x.name.trim().slice(0,80),icon:listIcons.includes(x.icon)?x.icon:'brand',
   exerciseIds:[...new Set(Array.isArray(x.exerciseIds)?x.exerciseIds.filter(validThumbnailId):[])]}])).values()];
}
function normalizeFolderOrder(data){
 return [...new Set(Array.isArray(data?.folderOrder)?data.folderOrder.filter(validListId):[])];
}
function normalizeListState(data){return {lists:normalizeLists(data),folderOrder:normalizeFolderOrder(data)};}
async function mutateLists(operation){
 if(!thumbnailReady||(!user&&!localReady))throw Error('請等待私人清單載入');
 const uid=user?.uid,g=generation,ref=user?sdk.doc(sdk.db,'users',uid,'settings',listDocId):null;
 const next=await privateSettingTransaction(ref,listDocId,async tx=>{
  if(g!==generation||user?.uid!==uid)throw Error('帳號已變更');
  const snap=await tx.get(ref),stored=snap.data(),{lists,folderOrder:previousOrder}=normalizeListState(stored),id=String(operation.id||'');
  let order=previousOrder;
  if(operation.type==='reorderFolders'){
   const current=orderedFolderIds(lists,order),target=String(operation.targetId||'');
   const from=current.indexOf(id),to=current.indexOf(target);
   if(from<0||to<0||typeof operation.after!=='boolean')throw Error('清單已更新，請重新排序');
   if(from===to||from===(operation.after?to+1:to-1))return {lists,folderOrder:order};
   current.splice(from,1);
   current.splice(current.indexOf(target)+(operation.after?1:0),0,id);
   const value={...(stored||{}),folderOrder:current};
   if(new TextEncoder().encode(JSON.stringify(value)).length>750000)throw Error('清單資料已達容量上限');
   tx.set(ref,value);
   return {lists,folderOrder:current};
  }
  if(operation.type==='removeExerciseEverywhere'){
   const exId=String(operation.exerciseId||'');
   for(const folder of lists)folder.exerciseIds=folder.exerciseIds.filter(x=>x!==exId);
   const value={...(stored||{}),lists,folderOrder:order};
   tx.set(ref,value);return {lists,folderOrder:order};
  }
  if(id===systemListId)throw Error('固定清單會自動更新，無法手動修改');
  const i=lists.findIndex(x=>x.id===id),folder=lists[i];
  if(operation.type==='duplicate'){
   const newId=String(operation.newId||''),name=String(operation.name||'').trim();
   if(!folder)throw Error('清單已不存在');
   if(!validListId(newId)||newId===systemListId||lists.some(x=>x.id===newId))throw Error('清單已存在');
   if(!name||name.length>80)throw Error('清單名稱或圖示格式錯誤');
   const customLists=lists.filter(x=>x.id!==systemListId).length;if(customLists>=listLimit())throw Error('最多建立 '+listLimit()+' 個清單（目前 '+customLists+' 個）');
   lists.splice(i+1,0,{id:newId,name,icon:folder.icon,exerciseIds:[...folder.exerciseIds]});
   if(order.length){const at=order.indexOf(id);if(at>=0)order.splice(at+1,0,newId);else order.push(newId);}
  }else if(operation.type==='create'||operation.type==='edit'){
   const name=String(operation.name||'').trim(),icon=operation.icon;
   const changingName=operation.type==='create'||operation.name!==undefined,changingIcon=operation.type==='create'||operation.icon!==undefined;
   if(!validListId(id)||(changingName&&(!name||name.length>80))||(changingIcon&&!listIcons.includes(icon)))throw Error('清單名稱或圖示格式錯誤');
   if(operation.type==='create'){
    if(folder)throw Error('清單已存在');
    const customLists=lists.filter(x=>x.id!==systemListId).length;if(customLists>=listLimit())throw Error('最多建立 '+listLimit()+' 個清單（目前 '+customLists+' 個）');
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
    if(from===target||from===(operation.after?target+1:target-1))return {lists,folderOrder:order};
    const [item]=items.splice(from,1);
    // Resolve the anchor in this transaction so other additions are preserved.
    items.splice(items.indexOf(operation.targetId)+(operation.after?1:0),0,item);
   }else throw Error('未知清單操作');
  }
  // Keep the saved folder ordering when ordinary list contents change.
  if(order.length)order=orderedFolderIds(lists,order);
  const value={...(stored||{}),lists,folderOrder:order};
  if(new TextEncoder().encode(JSON.stringify(value)).length>750000)throw Error('清單資料已達容量上限');
  tx.set(ref,value);return {lists,folderOrder:order};
 });
 if(g!==generation||user?.uid!==uid)throw Error('帳號已變更');
 exerciseLists=next.lists;folderOrder=next.folderOrder;window.StrengthApp?.refreshLists?.();if(typeof scheduleShareSync==='function')scheduleShareSync();
}

function normalizeGallery(data){
 const old=safeThumbnail(data?.image);
 const images=Array.isArray(data?.images)?data.images.map(x=>({id:String(x?.id||''),url:safeThumbnail(x?.url)})).filter(x=>/^[A-Za-z0-9_-]{1,80}$/.test(x.id)&&x.url):old?[{id:'legacy',url:old}]:[];
 const unique=[...new Map(images.map(x=>[x.id,x])).values()];
 const cover=typeof data?.cover==='string'?data.cover:old?'personal:legacy':'';
 return {images:unique,cover:cover.length<=100?cover:'',hiddenSystem:[...new Set(Array.isArray(data?.hiddenSystem)?data.hiddenSystem.filter(x=>systemGalleryKeys.includes(x)):[])]};
}
function thumbnailListener(){
 const uid=user.uid,g=generation,collection=sdk.collection(sdk.db,'users',uid,'settings');
 const active=()=>g===generation&&user?.uid===uid;
 const repaint=()=>window.StrengthApp?.refreshThumbnails?.();
 let entries=new Map(),fallbackStarted=false,fallbackTimer=null,deadline=null,settled=false,resolveInitial;
 const initial=new Promise(resolve=>{resolveInitial=resolve;});
 const settle=value=>{if(settled)return;settled=true;clearTimeout(fallbackTimer);clearTimeout(deadline);resolveInitial(value);};
 const apply=(changes,full,first,snap)=>{
  if(!active())return;
  const result=patchSnapshotMap(entries,changes,full,d=>{
   if(d.id.startsWith(thumbnailPrefix))return normalizeGallery(d.data());
   if(d.id===listDocId)return normalizeListState(d.data());
   if(d.id===routineDocId)return decodeRoutines(d.data());
   if(d.id===workoutSessionDocId)return decodeWorkout(d.data());
   if(d.id===shareDocId){const v=d.data()||{};return {accepted:Array.isArray(v.accepted)?v.accepted.filter(x=>typeof x==='string'):[],declined:Array.isArray(v.declined)?v.declined.filter(x=>typeof x==='string'):[]};}
   if(d.id==='private-catalog-v2'||d.id==='migration'||d.id===separationMarker)return d.data();
   return null;
  });
  entries=result.next;
  const marker=entries.get('private-catalog-v2');
  const wasSeparated=ownerLegacySeparated;ownerLegacySeparated=isAdmin&&entries.get(separationMarker)?.done===true;
  confirmedSettings={privateInitialized:marker?.initialized===true,storageMode:marker?.mode,
   markerPresent:entries.has('private-catalog-v2'),settingsEmpty:snap.empty,recordsMigrated:entries.get('migration')?.done===true};
  if(result.changed||!thumbnailReady){
   const incoming=new Map([...entries].filter(([id])=>id.startsWith(thumbnailPrefix)).map(([id,v])=>[id.slice(thumbnailPrefix.length),v]));
   const incomingListState=entries.get(listDocId)||{lists:[],folderOrder:[]},incomingLists=incomingListState.lists,incomingOrder=incomingListState.folderOrder;
   const galleriesChanged=!thumbnailReady||incoming.size!==thumbnailOverrides.size||[...incoming].some(([id,v])=>!same(v,thumbnailOverrides.get(id)));
   const listsChanged=!thumbnailReady||!same(exerciseLists,incomingLists)||!same(folderOrder,incomingOrder);
   thumbnailOverrides=incoming;exerciseLists=incomingLists;folderOrder=incomingOrder;shareState=entries.get(shareDocId)||{accepted:[],declined:[]};
   thumbnailReady=true;thumbnailError='';
   applyRoutineState(entries.get(routineDocId));
   applyWorkoutState(entries.get(workoutSessionDocId));
   if(galleriesChanged)repaint();
   window.StrengthApp?.refreshRoutines?.();
   if((galleriesChanged||listsChanged||wasSeparated!==ownerLegacySeparated)&&isReady())refresh();
   if(listsChanged)window.StrengthApp?.refreshLists?.();
  }
  settle(confirmedSettings);
 };
 const fail=e=>{if(!active())return;thumbnailError=e?.code==='permission-denied'?'Firestore 權限不足':(e?.message||'私人設定同步失敗');repaint();window.StrengthApp?.refreshLists?.();};
 const fallback=()=>{
  if(!active()||settled||fallbackStarted)return;
  fallbackStarted=true;
  // Only one fallback read; wait for it instead of launching redundant migration probes.
  deadline=setTimeout(()=>{if(!settled){fail(Error('私人設定讀取逾時，請重新整理'));settle(null);}},12000);
  serverDocs(collection).then(snap=>{
   if(active()&&!settled)apply(snap.docs.map(doc=>({type:'added',doc})),true,true,snap);
  }).catch(e=>{if(active()&&!settled){fail(e);settle(null);}});
 };
 const receive=confirmedSnapshotMap((changes,full,first,snap)=>apply(changes,full,first,snap));
 const unsub=sdk.onSnapshot(collection,{includeMetadataChanges:true},snap=>{if(active())receive(snap);},e=>{if(active()){fail(e);fallback();}});
 if(!settled)fallbackTimer=setTimeout(fallback,8000);
 unsubs.push(()=>{unsub();settle(null);});
 return initial;
}
async function mutateGallery(id,operation){
 if(canManagePublic())throw Error('管理員模式請使用公用圖片發布功能');
 if(!thumbnailReady||(!user&&!localReady)||!validThumbnailId(id))throw Error('請等待個人圖片設定載入');
 const uid=user?.uid,g=generation,ref=user?sdk.doc(sdk.db,'users',uid,'settings',thumbnailPrefix+id):null;
 const current=window.StrengthApp?.systemGalleryIds?window.StrengthApp.systemGalleryIds(id):window.systemGallery?.({id})?.map(x=>x.id);
 if(!Array.isArray(current))throw Error('請等待預設圖片資訊載入完成');
 const defaults=current.filter(x=>systemGalleryKeys.includes(x));
 const publicIds=window.StrengthApp?.publicGalleryIds?.(id)||[];
 const next=await privateSettingTransaction(ref,thumbnailPrefix+id,async tx=>{
  if(g!==generation||user?.uid!==uid)throw Error('帳號已變更');
  const snap=await tx.get(ref),v=normalizeGallery(snap.data());
  if(operation.type==='add'){
   if(v.images.length+publicIds.length+defaults.filter(x=>!v.hiddenSystem.includes(x)).length>=galleryLimit())throw Error('每個動作最多 '+galleryLimit()+' 張圖片（含預設圖片），請先刪除圖片');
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
    const shortfall=Math.max(0,v.images.length+defaults.length-galleryLimit());
    if(shortfall)throw Error('請先刪除 '+shortfall+' 張圖片，預留 '+defaults.length+' 張預設圖片所需容量，再恢復預設封面');
    v.hiddenSystem=[];v.cover='';
   }else if(operation.type==='cover'){
   const cover=String(operation.cover||'');
   if(cover.startsWith('system:')&&(!defaults.includes(cover)||v.hiddenSystem.includes(cover)))throw Error('預設圖片目前不可用');
    if(cover.startsWith('personal:')&&!v.images.some(x=>'personal:'+x.id===cover))throw Error('圖片已不存在');
   if(cover.startsWith('public:')&&!publicIds.includes(cover))throw Error('公用圖片目前不可用');
   if(cover&&!/^(personal|system|public):[A-Za-z0-9_-]{1,80}$/.test(cover))throw Error('封面格式錯誤');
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
 document.body.classList.toggle('public-admin',canManagePublic());
 document.body.classList.toggle('cloud-guest',!user);
 document.body.classList.remove('cloud-viewer');
 const signed=!!authenticatedUser;
 if(login)login.hidden=signed;if(logout)logout.hidden=!signed;
 const mode=accountMode(),label=startupT(({guest:'訪客',member:'一般會員',vip:'VIP 會員',vvip:'VVIP 會員',admin:'管理員'})[mode],({guest:'Guest',member:'Member',vip:'VIP',vvip:'VVIP',admin:'Administrator'})[mode]);
 if(cloudUser)cloudUser.textContent=(signed?(authenticatedUser.displayName||authenticatedUser.email||'Google 使用者'):'訪客')+' · '+label;
 const access=$('#publicShareOpen');if(access)access.hidden=true;
 const switcher=$('#cfitModeSwitcher'),select=$('#cfitModeSelect');
 if(switcher)switcher.hidden=!ownerAccount(authenticatedUser);
 if(select){if(ownerAccount(authenticatedUser)&&[...select.options].map(o=>o.value).join(',')!=='vvip,admin'){select.replaceChildren(...[['vvip',startupT('VVIP 會員','VVIP')],['admin',startupT('管理員','Administrator')]].map(([value,text])=>{const o=document.createElement('option');o.value=value;o.textContent=text;return o;}));}select.value=mode;select.disabled=modeSwitching||repairingPublic;}
 const audit=$('#cfitPublicRepair');if(audit){audit.hidden=true;audit.disabled=repairingPublic||!isReady();}
 const muscleAudit=$('#cfitMuscleAudit');if(muscleAudit){muscleAudit.hidden=true;muscleAudit.disabled=repairingPublic||!isReady();}
 const separate=$('#cfitSeparateCatalog');if(separate){separate.hidden=true;}
 const memberShare=$('#cfitMemberShare');if(memberShare){memberShare.hidden=!ownerWorkspace()||canManagePublic();memberShare.disabled=repairingPublic||writing||!isReady();}
 const legacyCheck=$('#cfitLegacyCheck');if(legacyCheck){legacyCheck.hidden=true;}
 const admDup=$('#cfitAdminDupMigrate');if(admDup){admDup.hidden=true;}
 const personalLib=$('#cfitPersonalLibrary');if(personalLib){personalLib.hidden=!ownerWorkspace()||canManagePublic();personalLib.disabled=repairingPublic||writing||!isReady();}
 const legacyRun=$('#cfitLegacyMigrate');if(legacyRun){const pending=Boolean(user&&!isAdmin&&legacyPlanState?.plan&&legacyPlanState?.status?.state!=='done');legacyRun.hidden=!pending;legacyRun.disabled=writing||!isReady();}
 const archived=$('#cfitOldPreviewExport');if(archived)archived.hidden=canManagePublic()||!ownerAccount(authenticatedUser)||!oldPreviewData().length;
 const role=$('#cfitAccountRole');if(role)role.textContent=label;
 renderPublicUpdateCard();
 const note=$('#currentUserUid');if(note){note.textContent='';note.hidden=true;}
}
function merged(base,pending){const out=new Map(base);for(const [id,v] of pending){if(v===null)out.delete(id);else out.set(id,v);}return out;}
function effectiveRecord(id){
 const own=pendingRecords.has(id)?copy(pendingRecords.get(id)||[]):copy(records.get(id)||[]);
 const sources=Object.keys(legacyExcelAlias).filter(k=>legacyExcelAlias[k]===id);
 if(!sources.length)return own;
 const seen=new Set(own.map(x=>JSON.stringify(x)));
 for(const s of sources)for(const entry of (pendingRecords.has(s)?pendingRecords.get(s)||[]:records.get(s)||[])){
  const key=JSON.stringify(entry);if(!seen.has(key)){seen.add(key);own.push(copy(entry));}
 }
 return own;
}
function refresh(force=false){
 const source=!user&&!localReady?new Map():currentCatalog();
 const items=[...source].map(([id,e])=>{const row={...copy(isAdmin?displayedDefinition(id,e):e),id,history:user&&recordsLoaded?effectiveRecord(id):!user&&localReady?copy(localData.records[id]||[]):[]};delete row.publicGallery;delete row.localizedText;return row;});
 const context=JSON.stringify([generation,isReady(),isAdmin,accountMode(),canManagePublic()]);
 const publicPhotos=[...source.keys()].map(id=>[id,getPublicGallery(id)]).filter(([,g])=>g.images.length);
 const publicText=[...source.keys()].map(id=>[id,getPublicText(id)?.translations]).filter(([,t])=>t&&Object.keys(t).length);
 const signature=JSON.stringify([context,items,publicPhotos,publicText]);
 if(!force&&signature===lastPresented){perf.duplicateRendersSkipped++;return;}
 const full=force||context!==lastPresentationContext;
 lastPresented=signature;lastPresentationContext=context;perf.renders++;
 window.StrengthApp.replaceExercises(items,{full});
 const photoSignature=JSON.stringify(publicPhotos);
 if(photoSignature!==lastPublicPhotoSignature){lastPublicPhotoSignature=photoSignature;window.StrengthApp?.refreshThumbnails?.();}
 const textSignature=JSON.stringify(publicText);
 if(textSignature!==lastPublicTextSignature){lastPublicTextSignature=textSignature;window.StrengthApp?.refreshPublicText?.();}

}
function errorText(e){
 console.error('Firebase',e);
 if(e?.code==='permission-denied')return 'Firestore 權限不足，請先發布此版本的 firestore.rules';
 if(e?.code==='auth/unauthorized-domain')return '目前網站網域尚未加入 Firebase 授權清單';
 if(e?.code==='auth/popup-blocked')return '登入視窗被封鎖';
 return e?.message||'未知錯誤';
}
function stopListeners(){generation++;clearTimeout(timer);lastPresented=null;lastPresentationContext=null;for(const f of unsubs)try{f();}catch{}unsubs=[];}
function publicShard(path){
 if(publicShardRequests.has(path)){perf.publicShardReuses++;return publicShardRequests.get(path);}
 perf.publicShardFetches++;
 const request=fetch(new URL(path,import.meta.url),{credentials:'omit'}).then(async response=>{
  if(!response.ok)throw Error('Public catalog HTTP '+response.status);
  const rows=await response.json();
  if(!Array.isArray(rows)||!rows.length)throw Error('Invalid public catalog');
  return rows;
 }).catch(error=>{publicShardRequests.delete(path);throw error;});
 publicShardRequests.set(path,request);return request;
}
function loadPublicFiles(files){
 return Promise.all(files.map(publicShard)).then(groups=>{
  const catalog=new Map();
  for(const row of groups.flat()){
   if(!row||!validThumbnailId(row.id)||typeof row.name!=='string'||!row.name.trim()||catalog.has(row.id)
      ||Object.hasOwn(row,'history')||Object.hasOwn(row,'rpe')||Object.hasOwn(row,'_cfitHidden'))throw Error('Invalid public exercise');
   catalog.set(row.id,row);
  }
  return catalog;
 }).catch(error=>{for(const path of files)publicShardRequests.delete(path);throw error;});
}
function getPublishedCatalog(){return Promise.resolve(new Map());}
async function showGuestCatalog(g){
 try{
  if(g!==generation||user)return;
  publicLoaded=true;guestCatalogError=false;loadPublicCatalog(g);
  localData=readLocal();localReady=true;thumbnailReady=true;
  thumbnailOverrides=new Map(Object.entries(localData.settings).filter(([id])=>id.startsWith(thumbnailPrefix)).map(([id,v])=>[id.slice(thumbnailPrefix.length),normalizeGallery(v)]));
  exerciseLists=normalizeLists(localData.settings[listDocId]);folderOrder=normalizeFolderOrder(localData.settings[listDocId]);
  applyRoutineState(decodeRoutines(localData.settings[routineDocId]));
  applyWorkoutState(decodeWorkout(localData.settings[workoutSessionDocId]));
  refresh();window.StrengthApp?.refreshQuota?.();status(guestStatus());
 }catch(e){
  if(g!==generation||user)return;
  console.error('Local data',e);guestCatalogError=true;localReady=false;
  status(startupT('本機資料載入失敗，原資料未變更：','Local data unavailable: ')+e.message);
 }
}
async function fetchPublicCatalog(){
 const snap=await sdk.getDocs(sdk.collection(sdk.db,'catalog','exercises','items'));
 return new Map(snap.docs.map(d=>[d.id,withoutHistory({...d.data(),id:d.id})]).filter(([id,e])=>validThumbnailId(id)&&validDefinition(e)&&e._cfitHidden!==true));
}
async function loadPublicCatalog(g){
 try{
  const catalog=await fetchPublicCatalog();
  if(g!==generation)return;
  shared=catalog;retainedPublicIds.clear();
  publicCatalogTotal=[...catalog.keys()].filter(id=>String(id).startsWith('pub-')).length;
  publicCatalogCheckedAt=Date.now();renderPublicUpdateCard();
  refresh();
 }catch(e){console.error('Public catalog',e?.code||e?.message);}
}
// Diff a freshly read public catalog against the loaded one. Modified
// personal versions are protected (definition/media split, guideline 4.2);
// disappeared exercises keep their last confirmed row. Pure: callers pass
// the modified-state lookup so this stays testable without Firebase.
function diffPublicCatalog(oldCatalog,newCatalog,retainedIds,stateOf){
 const isPub=id=>String(id).startsWith('pub-');
 const next=new Map(newCatalog),nextRetained=new Set();
 let added=0,updated=0,protectedCount=0,removedRetained=0;
 for(const [id,row] of newCatalog){
  if(!isPub(id))continue;
  const old=oldCatalog.get(id);
  if(!old){added++;continue;}
  if(structurallySame(withoutHistory(old),withoutHistory(row))){continue;}
  const st=stateOf?stateOf(id):null;
  const definitionChanged=!structurallySame(definitionFields(old),definitionFields(row));
  const mediaChanged=!structurallySame(mediaFields(old),mediaFields(row));
  if((st?.definitionModified&&definitionChanged)||(st?.mediaModified&&mediaChanged))protectedCount++;
  else updated++;
 }
 for(const [id,row] of oldCatalog){
  if(!isPub(id)||newCatalog.has(id))continue;
  // Disappeared/unpublished: keep the last confirmed row and ID.
  next.set(id,row);nextRetained.add(id);
  if(!retainedIds.has(id))removedRetained++;
 }
 const total=[...newCatalog.keys()].filter(isPub).length;
 return {added,updated,protected:protectedCount,removedRetained,total,
  changed:added+updated+protectedCount+removedRetained>0,next,nextRetained};
}
function publicUpdateErrorText(e){
 if(e?.code==='resource-exhausted'||e?.status===429||/429|quota/i.test(String(e?.message||'')))
  return startupT('Firestore 免費額度已用完（429），目前公用庫保持不變，稍後再試。','Firestore free quota exhausted (429). Current library kept; try again later.');
 if(e?.code==='permission-denied')
  return startupT('權限不足，無法讀取公用庫；目前內容保持不變。','Permission denied reading the public library. Current content kept.');
 if(e?.code==='unavailable'||/offline|network|failed to fetch/i.test(String(e?.message||'')))
  return startupT('目前離線或網路不穩，公用庫保持不變，恢復連線後再試。','Offline or network unstable. Library kept; retry when reconnected.');
 return startupT('公用庫更新失敗，目前內容保持不變：','Public library update failed; current content kept: ')+(e?.message||e);
}
// Manual settings-page update: exactly one catalog re-read per press, no
// listener, no personal writes. Concurrent presses share one request.
function updatePublicCatalog(){
 if(publicUpdatePromise)return publicUpdatePromise;
 if(canManagePublic())return Promise.reject(Error(startupT('管理員模式直接管理公用庫，不需要手動更新','Admin mode manages the public library directly')));
 const g=generation,uid=user?.uid||null;
 publicUpdateError='';renderPublicUpdateCard();
 publicUpdatePromise=(async()=>{
  try{
   if(typeof navigator!=='undefined'&&navigator.onLine===false)
    throw Object.assign(Error('offline'),{code:'unavailable'});
   if(!sdk)throw Error(startupT('雲端服務尚未連線，請稍後再試','Cloud service not connected yet; try again shortly'));
   const fresh=await fetchPublicCatalog();
   if(g!==generation||(user?.uid||null)!==uid)throw Error(startupT('帳號已變更，未套用本次更新','Account changed; update not applied'));
   const diff=diffPublicCatalog(shared,fresh,retainedPublicIds,id=>definitionState(id));
   shared=diff.next;
   retainedPublicIds.clear();for(const id of diff.nextRetained)retainedPublicIds.add(id);
   publicCatalogTotal=diff.total;publicCatalogCheckedAt=Date.now();
   publicUpdateResult={added:diff.added,updated:diff.updated,protected:diff.protected,
    removedRetained:diff.removedRetained,total:diff.total,checkedAt:publicCatalogCheckedAt};
   refresh();window.StrengthApp?.refreshQuota?.();
   return publicUpdateResult;
  }catch(e){
   publicUpdateError=publicUpdateErrorText(e);
   throw e;
  }finally{
   publicUpdatePromise=null;renderPublicUpdateCard();
  }
 })();
 renderPublicUpdateCard();
 return publicUpdatePromise;
}
function publicUpdateSummaryText(r){
 if(!r)return '';
 if(!r.added&&!r.updated&&!r.protected&&!r.removedRetained)
  return startupT('公用庫已是最新。','Public library is up to date.');
 return startupT(
  '新增 '+r.added+'、已更新 '+r.updated+'、已修改受保護 '+r.protected+'、已下架保留 '+r.removedRetained+'。',
  'Added '+r.added+', updated '+r.updated+', protected (your edits) '+r.protected+', unpublished kept '+r.removedRetained+'.');
}
function renderPublicUpdateCard(){
 const card=$('#cfitPublicUpdateCard');if(!card)return;
 card.hidden=canManagePublic();
 if(card.hidden)return;
 const title=$('#cfitPublicUpdateTitle'),desc=$('#cfitPublicUpdateDesc'),
  btn=$('#cfitPublicUpdateBtn'),meta=$('#cfitPublicUpdateMeta'),result=$('#cfitPublicUpdateResult');
 if(title)title.textContent=startupT('公用庫更新','Public library update');
 if(desc)desc.textContent=startupT(
  '更新公用動作及預設圖片。只更新未個人修改的定義，你自己的修改、私人照片、影片連結與訓練紀錄都會保留。',
  'Update public exercises and default images. Only definitions you have not edited are updated; your edits, private photos, video links and records are kept.');
 const busy=Boolean(publicUpdatePromise);
 if(btn){btn.disabled=busy;btn.textContent=busy?startupT('更新中…','Updating…'):startupT('檢查並更新公用庫','Check for public library updates');
  btn.onclick=()=>{updatePublicCatalog().catch(()=>{});};}
 if(meta){
  const total=publicCatalogTotal===null?startupT('公用動作：—','Public exercises: —')
   :startupT('公用動作共 '+publicCatalogTotal+' 個','Public exercises: '+publicCatalogTotal);
  const when=publicCatalogCheckedAt?new Date(publicCatalogCheckedAt).toLocaleString(startupT('zh-TW','en-US')):'—';
  meta.textContent=total+startupT('｜上次檢查：',' | Last checked: ')+when;
 }
 if(result)result.textContent=publicUpdateError||publicUpdateSummaryText(publicUpdateResult);
}
function publicListener(){/* one-shot loadPublicCatalog; no listener (quota) */}
function memberSharedListener(){
 // Only a signed-in non-admin account requests the private collection.
 // Rules allow just the designated member (and admin, who does not need
 // it); everyone else receives permission-denied, which is expected and
 // must not surface as an error or block the rest of the catalog.
 if(!user||isAdmin)return;
 const uid=user.uid,g=generation,active=()=>g===generation&&user?.uid===uid&&!isAdmin;
 const receive=confirmedSnapshotMap((changes,full,first)=>{
  if(!active())return;
  const result=patchSnapshotMap(memberShared,changes,full,d=>withoutHistory({...d.data(),id:d.id}));
  memberShared=new Map([...result.next].filter(([id,e])=>validThumbnailId(id)&&sharedVisible(id,e)&&typeof e.name==='string'&&e.name.trim()&&e._cfitHidden!==true));
  if(result.changed||first){refresh();window.StrengthApp?.refreshQuota?.();}
 });
 const unsub=sdk.onSnapshot(sdk.collection(sdk.db,'memberSharedExercises'),{includeMetadataChanges:true},
  snap=>{if(active())receive(snap);},
  e=>{if(active()&&e?.code!=='permission-denied')console.error('Member shared catalog',e?.code||e?.message);});
 unsubs.push(unsub);
}
function msPublishRows(ids,catalog,personalRows,staticRows){
 const rows=new Map();
 for(const id of ids){
  const personalRow=personalRows.get(id);
  if(personalRow?._cfitHidden===true)continue;
  const mergedRow={...(staticRows.get(id)||{}),...(catalog.get(id)||{}),...(personalRow||{})};
  if(typeof mergedRow.name!=='string'||!mergedRow.name.trim())continue;
  const e=withoutHistory({...mergedRow,id,_cfitPersonalCopy:true,_cfitSourceId:id});
  delete e._cfitHidden;
  // Legacy muscle fields come from the corrected static catalog (the
  // owner's private copies may predate the muscle-audit migration);
  // fedb personal copies keep the owner's current definition as-is.
  const base=staticRows.get(id);
  if(base&&!dbExercise(id,base))for(const k of ['primaryMuscles','secondaryMuscles','primary','secondary','detail','primaryManual','secondaryManual','large'])
   if(Object.hasOwn(base,k))e[k]=copy(base[k]);else delete e[k];
  rows.set(id,e);
 }
 return rows;
}
async function publishMemberShared(){
 if(!ownerWorkspace()||canManagePublic()||!isReady()||repairingPublic||writing||pendingShared.size||pendingPersonal.size||pendingRecords.size)
  throw Error('請切回日常訓練模式並等待同步完成，再同步自新增動作給會員');
 const g=generation,uid=user.uid,active=()=>g===generation&&user?.uid===uid&&ownerWorkspace()&&!canManagePublic();
 repairingPublic=true;writing=true;roleUI();
 try{
  // Source of truth: exactly the owner's current 新增動作 set
  // (customIds: own custom exercises + marked personal copies of public-DB
  // exercises). Definitions are full copies (static/public base under the
  // owner catalog under personal edits) so the member keeps standalone
  // definitions if the public catalog is retired. Stale shared docs from
  // earlier syncs are left in place, never deleted.
  const staticRows=await getPublishedCatalog();
  if(!active())throw Error('帳號已變更');
  const ids=customIds()||[];
  const rows=msPublishRows(ids,ownerCatalog(),merged(personal,pendingPersonal),staticRows);
  const missing=ids.filter(id=>!rows.has(id));
  if(missing.length)throw Error('以下新增動作缺少完整定義，未同步：'+missing.join('、'));
  if(!rows.size)throw Error('目前沒有可同步的自新增動作');
  const fedbCount=[...rows.keys()].filter(id=>String(id).startsWith('fedb-')).length;
  if(!confirm('將目前 '+rows.size+' 個新增動作（含公用庫個人副本 '+fedbCount+' 個）複製給指定會員？\n會出現在她的「新增動作」資料夾，不佔她的自建配額；僅該會員登入後看得到，訪客與其他帳號無法讀取；不會修改她的訓練紀錄、清單或個人修改。\n之後你刪除的動作不會自動從分享副本移除（避免她已記錄的動作定義消失）。'))return null;
  let written=0;
  const entries=[...rows];
  for(let i=0;i<entries.length;i+=150){
   if(!active())throw Error('帳號已變更，已同步 '+written+' 筆，可重新執行續完');
   const batch=sdk.writeBatch(sdk.db);
   for(const [id,e] of entries.slice(i,i+150))batch.set(sdk.doc(sdk.db,'memberSharedExercises',id),e);
   await batch.commit();written+=Math.min(150,entries.length-i);
   status('自新增動作同步給會員中：'+written+'／'+entries.length+' 筆');
  }
  status('已同步 '+written+' 個自新增動作給指定會員（僅她可見，紀錄未修改）');
  return {published:written};
 }finally{repairingPublic=false;writing=false;roleUI();}
}

/* Legacy cleanup migration (staged, confirmable, reversible):
 * A. Admin (daily mode) reviews legacy exercises unreferenced by the admin,
 *    picks a public-DB replacement (or "keep via memberSharedExercises")
 *    per row, and publishes a plan to memberMigrations/legacy-cleanup-v1.
 * B. The designated member sees a prompt, confirms, and her records/lists/
 *    galleries/personal definitions are remapped old-id -> fedb-id after a
 *    backup document is written and verified. Nothing runs silently.
 * C. Only after the member status document says done may the admin export
 *    the delete list; removing definitions from shards/Firestore catalog
 *    is a separate, later step so her old records never lose their
 *    definition display mid-migration. */
const LEGACY_PLAN_ID='legacy-cleanup-v1';
const LEGACY_STATUS_ID='legacy-cleanup-v1-status';
const LEGACY_BACKUP_ID='legacy-cleanup-v1-backup';
let legacyPlanState=null; // {plan,status} cache for button visibility
// ---- pure helpers (unit-tested in tests/legacy-cleanup.cjs) ----
function lcNormName(s){
 return String(s||'').normalize('NFKC').toLowerCase()
  .replace(/[（(][^）)]*[）)]/g,'')
  .replace(/[^a-z0-9\u3400-\u9fff]/g,'');
}
function lcBigrams(s){const out=new Set();for(let i=0;i+1<s.length;i++)out.add(s.slice(i,i+2));return out;}
function lcNameScore(a,b){
 const x=lcNormName(a),y=lcNormName(b);
 if(!x||!y)return 0;
 if(x===y)return 100;
 let score=0;
 if(x.includes(y)||y.includes(x))score=Math.max(score,Math.round(70*Math.min(x.length,y.length)/Math.max(x.length,y.length))+10);
 const bx=lcBigrams(x),by=lcBigrams(y);
 if(bx.size&&by.size){
  let hit=0;for(const g of bx)if(by.has(g))hit++;
  score=Math.max(score,Math.round(80*2*hit/(bx.size+by.size)));
 }
 return score;
}
const LC_EQUIP_SYNONYMS=[['cable','滑輪','繩索'],['史密斯','smith'],['啞鈴','dumbbell'],['槓鈴','barbell'],['壺鈴','kettlebell'],['徒手','body only'],['器械','machine'],['藥球','medicine ball'],['彈力帶','bands','band']];
function lcEquipTokens(e){
 const raw=[...(Array.isArray(e?.equipments)?e.equipments:[]),e?.equipment||'',e?.externalSource?.equipment||''].join(' ').toLowerCase();
 const out=new Set();
 for(const group of LC_EQUIP_SYNONYMS)if(group.some(w=>raw.includes(w)))out.add(group[0]);
 return out;
}
const LC_TERM_MAP=[['硬舉','deadlift'],['深蹲','squat'],['臥推','bench press'],['肩推','shoulder press'],['划船','row'],['下拉','pulldown'],['引體向上','pull-up'],['彎舉','curl'],['側平舉','lateral raise'],['前平舉','front raise'],['飛鳥','fly'],['腿推','leg press'],['腿部伸展','leg extension'],['腿彎曲','leg curl'],['腿後勾','leg curl'],['臀橋','glute bridge'],['臀推','hip thrust'],['弓箭步','lunge'],['分腿蹲','split squat'],['捲腹','crunch'],['仰臥起坐','sit-up'],['伏地挺身','push-up'],['平板撐','plank'],['夾胸','fly'],['提踵','calf raise'],['外展','abduction'],['內收','adduction'],['三頭','triceps'],['二頭','biceps'],['擺盪','swing'],['戰繩','battle rope'],['藥球','medicine ball'],['哈克','hack'],['羅馬椅','hyperextension'],['側彎','side bend'],['轉體','twist']];
function lcSuggestMatches(legacy,fedbRows,zhByEnId){
 const scored=[];
 const legacyName=String(legacy.name||'');
 for(const f of fedbRows){
  const zh=zhByEnId?.[f.externalSource?.id]?.zh||'';
  let score=Math.max(lcNameScore(legacy.name,zh),lcNameScore(legacy.name,f.name));
  // Core-movement terms: legacy zh term present and fedb en/zh carries the
  // equivalent movement word (e.g. 硬舉 -> Deadlift) is a strong signal
  // even when modifiers make the full names differ.
  for(const [term,en] of LC_TERM_MAP){
   if(legacyName.includes(term)&&(String(f.name||'').toLowerCase().includes(en)||zh.includes(term))){
    score=Math.max(score,zh.includes(term)?72:64);break;
   }
  }
  const eqA=lcEquipTokens(legacy),eqB=lcEquipTokens(f);
  if(eqA.size&&eqB.size)score+=[...eqA].some(x=>eqB.has(x))?8:-12;
  const pmA=new Set(legacy.primaryMuscles||[]),pmB=new Set(f.primaryMuscles||[]);
  if(pmA.size&&pmB.size)score+=[...pmA].some(x=>pmB.has(x))?6:-10;
  scored.push({id:f.id,name:f.name,zhName:zh,score:Math.max(0,Math.min(100,score))});
 }
 scored.sort((a,b)=>b.score-a.score);
 const top=scored[0];
 const confidence=!top||top.score<55?'none':top.score>=85?'clear':'possible';
 return {confidence,candidates:scored.slice(0,5)};
}
function lcHistoryKey(entry){return JSON.stringify(stable(entry));}
function lcMergeHistory(oldHistory,newHistory){
 const seen=new Map();
 for(const entry of [...(Array.isArray(newHistory)?newHistory:[]),...(Array.isArray(oldHistory)?oldHistory:[])]){
  if(entry&&typeof entry==='object')seen.set(lcHistoryKey(entry),copy(entry));
 }
 return [...seen.values()].sort((a,b)=>{
  const da=String(a.date||a.time||a.createdAt||''),db=String(b.date||b.time||b.createdAt||'');
  return da<db?-1:da>db?1:lcHistoryKey(a)<lcHistoryKey(b)?-1:1;
 });
}
// Compute every write for the member migration from plain state snapshots.
// mappings: [{fromId,toId,action:'migrate'|'keep'}]; keep rows never touch
// her data (the definition moves to memberSharedExercises instead).
function lcComputeMigration(state,mappings){
 const records=new Map(state.records),personal=new Map(state.personal);
 const galleries=new Map(state.galleries);
 let lists=copy(state.lists||[]);
 const writes={records:{},personal:{},galleries:{},lists:null};
 const report={migrated:[],kept:[],skipped:[],recordEntries:0,deduped:0};
 for(const m of mappings){
  if(m.action==='keep'){report.kept.push(m.fromId);continue;}
  if(!m.toId||m.toId===m.fromId){report.skipped.push({id:m.fromId,reason:'no-target'});continue;}
  const oldHist=records.get(m.fromId)||[],newHist=records.get(m.toId)||[];
  if(oldHist.length){
   const mergedHist=lcMergeHistory(oldHist,newHist);
   report.deduped+=oldHist.length+newHist.length-mergedHist.length;
   report.recordEntries+=oldHist.length;
   writes.records[m.toId]={history:mergedHist};
   writes.records[m.fromId]=null;
   records.set(m.toId,mergedHist);records.delete(m.fromId);
  }
  let listChanged=false;
  lists=lists.map(folder=>{
   if(!folder.exerciseIds?.includes(m.fromId))return folder;
   listChanged=true;
   return {...folder,exerciseIds:[...new Set(folder.exerciseIds.map(id=>id===m.fromId?m.toId:id))]};
  });
  if(listChanged)writes.lists=lists;
  const oldGallery=galleries.get(m.fromId);
  if(oldGallery&&(oldGallery.images?.length||oldGallery.cover||oldGallery.hiddenSystem?.length)){
   const targetGallery=galleries.get(m.toId);
   const targetHas=targetGallery&&(targetGallery.images?.length||targetGallery.cover||targetGallery.hiddenSystem?.length);
   if(targetHas){
    // Conflict: her target gallery wins; the old one stays in the backup
    // and is reported, never silently merged or dropped.
    report.skipped.push({id:m.fromId,reason:'gallery-conflict-kept-target'});
   }else{
    writes.galleries[m.toId]=copy(oldGallery);
    writes.galleries[m.fromId]=null;
    galleries.set(m.toId,copy(oldGallery));galleries.delete(m.fromId);
   }
  }
  const oldDef=personal.get(m.fromId);
  if(oldDef){
   if(oldDef._cfitHidden===true){
    // She hid the old exercise; do not hide the public replacement.
    writes.personal[m.fromId]=null;personal.delete(m.fromId);
    report.skipped.push({id:m.fromId,reason:'hidden-marker-not-carried'});
   }else if(personal.has(m.toId)){
    // Both edited: keep both definitions, report, never discard hers.
    report.skipped.push({id:m.fromId,reason:'personal-definition-kept-both'});
   }else{
    // Carry her edited definition over as an override of the public row.
    const carried={...copy(oldDef),id:m.toId};
    delete carried._cfitHidden;delete carried.history;delete carried.rpe;
    writes.personal[m.toId]=carried;
    writes.personal[m.fromId]=null;
    personal.set(m.toId,carried);personal.delete(m.fromId);
   }
  }
  report.migrated.push(m.fromId);
 }
 return {writes,report};
}
function lcBackupPayload(state,mappings,planVersion){
 const ids=new Set();
 for(const m of mappings){ids.add(m.fromId);if(m.toId)ids.add(m.toId);}
 const pick=map=>Object.fromEntries([...ids].filter(id=>map.has(id)).map(id=>[id,copy(map.get(id))]));
 return {planVersion,createdAt:new Date().toISOString(),
  records:Object.fromEntries(Object.entries(pick(state.records)).map(([id,h])=>[id,{history:h}])),
  personal:pick(state.personal),galleries:pick(state.galleries),
  lists:copy(state.lists||[]),folderOrder:copy(state.folderOrder||[])};
}
// ---- stage A: admin review + publish plan ----
function lcDialog(title,bodyHtml){
 document.getElementById('cfitLegacyDialog')?.remove();
 const wrap=document.createElement('div');
 wrap.id='cfitLegacyDialog';
 wrap.style.cssText='position:fixed;inset:0;z-index:200;background:rgba(16,24,40,.55);display:flex;align-items:center;justify-content:center;padding:16px';
 const box=document.createElement('div');
 box.style.cssText='background:#fff;color:#172033;border-radius:16px;max-width:860px;width:100%;max-height:88vh;overflow:auto;padding:20px';
 const h=document.createElement('h3');h.textContent=title;h.style.margin='0 0 12px';
 const body=document.createElement('div');body.innerHTML=bodyHtml;
 box.append(h,body);wrap.append(box);document.body.append(wrap);
 return {wrap,body,close:()=>wrap.remove()};
}
const lcEsc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function lcReadPlanAndStatus(){
 const [planSnap,statusSnap]=await Promise.all([
  serverDoc(sdk.doc(sdk.db,'memberMigrations',LEGACY_PLAN_ID)),
  serverDoc(sdk.doc(sdk.db,'memberMigrations',LEGACY_STATUS_ID))]);
 return {plan:planSnap.exists()?planSnap.data():null,
         status:statusSnap.exists()?statusSnap.data():null};
}
async function legacyCleanupAdmin(){
 throw publicRetiredError();
 if(!ownerWorkspace()||canManagePublic()||!isReady()||repairingPublic||writing||pendingShared.size||pendingPersonal.size||pendingRecords.size)
  throw Error('請切回日常訓練模式並等待同步完成，再檢查隱藏舊動作');
 const g=generation,uid=user.uid,active=()=>g===generation&&user?.uid===uid&&ownerWorkspace()&&!canManagePublic();
 repairingPublic=true;writing=true;roleUI();
 try{
  const staticRows=await getPublishedCatalog();
  if(!active())throw Error('帳號已變更');
  let existing={plan:null,status:null};
  try{existing=await lcReadPlanAndStatus();}catch(e){if(e?.code!=='permission-denied')throw e;}
  if(!active())throw Error('帳號已變更');
  const refs=referencedLegacyIds();
  const hidden=[...legacyCatalog(staticRows).values()].filter(e=>!refs.has(e.id));
  const fedbRows=[...dbCatalog(staticRows).values()];
  const zhByEnId=window.MyFitLogFedbZh||{};
  const rows=hidden.map(e=>({exercise:e,...lcSuggestMatches(e,fedbRows,zhByEnId)}));
  const statusLine=existing.plan
   ?'已發布計畫（'+lcEsc(existing.plan.createdAt||'')+'，'+(existing.plan.mappings?.length||0)+' 筆）；會員狀態：'
     +(existing.status?.state==='done'?'已完成遷移（'+lcEsc(existing.status.completedAt||'')+'，遷移 '+(existing.status.report?.migrated?.length||0)+' 個動作）'
       :existing.status?'進行中／未完成':'尚未執行')
   :'尚未發布遷移計畫。';
  const confLabel={clear:'明確對應',possible:'可能對應',none:'無對應（建議保留）'};
  const bodyHtml='<p class="muted">未被你的紀錄／清單／圖片引用的舊自新增動作共 '+rows.length+' 個。'
   +'勾選要處理的，選公用庫對應動作（紀錄會遷移過去）或「保留」'
   +'（定義改放私有分享區，只給指定會員看）。未勾選的不動。</p>'
   +'<p class="muted">'+statusLine+'</p>'
   +'<datalist id="lcFedbList">'+fedbRows.map(f=>'<option value="'+lcEsc((zhByEnId[f.externalSource?.id]?.zh||f.name)+' ('+f.id+')')+'"></option>').join('')+'</datalist>'
   +'<div style="display:flex;flex-direction:column;gap:8px">'
   +rows.map((r,i)=>{
     const top=r.candidates[0];
     const options=r.candidates.map(c=>'<option value="'+lcEsc(c.id)+'"'+(r.confidence!=='none'&&c===top?' selected':'')+'>'
       +lcEsc(c.zhName||c.name)+'（'+lcEsc(c.name)+'，'+c.score+' 分）</option>').join('');
     return '<label style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;border:1px solid #edf0f5;border-radius:10px;padding:8px">'
      +'<input type="checkbox" data-lc-check="'+i+'"'+(r.confidence==='clear'?' checked':'')+'>'
      +'<span style="min-width:180px"><strong>'+lcEsc(r.exercise.name)+'</strong><br><small class="muted">'+lcEsc(r.exercise.id)+' · '+confLabel[r.confidence]+'</small></span>'
      +'<select data-lc-target="'+i+'" style="flex:1;min-width:220px">'
      +'<option value="__keep__"'+(r.confidence==='none'?' selected':'')+'>保留（改放私有分享區給會員）</option>'
      +options+'</select>'
      +'<input data-lc-search="'+i+'" list="lcFedbList" placeholder="或搜尋其他公用庫動作改選" style="flex:1;min-width:200px"></label>';
    }).join('')
   +'</div>'
   +'<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">'
   +'<button type="button" class="btn small primary" data-lc-publish>發布遷移計畫給會員</button>'
   +'<button type="button" class="btn small" data-lc-export '+(existing.status?.state==='done'?'':'disabled title="會員完成遷移後才能匯出待刪除清單"')+'>匯出待刪除清單（階段 C）</button>'
   +'<button type="button" class="btn small" data-lc-close>關閉</button></div>'
   +(existing.status?.state==='done'
     ?'<p class="muted">會員已完成，可匯出待刪除清單交由後續刪除靜態 catalog 與 Firestore 公用庫中的舊定義。</p>'
     :'<p class="muted">階段 C 已鎖定：會員未完成遷移前不能刪除定義，否則她的舊紀錄會失去動作名稱顯示。</p>');
  const dlg=lcDialog('檢查隱藏舊動作（階段 A／C）',bodyHtml);
  dlg.body.querySelector('[data-lc-close]').onclick=()=>dlg.close();
  const exportBtn=dlg.body.querySelector('[data-lc-export]');
  if(exportBtn)exportBtn.onclick=()=>{
   if(existing.status?.state!=='done'||!existing.plan)return;
   const payload={planVersion:existing.plan.version,deleteIds:existing.plan.deleteIds||[],
    mappings:existing.plan.mappings||[],memberStatus:existing.status};
   const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));
   const a=document.createElement('a');a.href=url;a.download='legacy-cleanup-delete-list.json';a.click();
   setTimeout(()=>URL.revokeObjectURL(url),5000);
  };
  dlg.body.querySelector('[data-lc-publish]').onclick=async()=>{
   try{
    if(!active())throw Error('帳號已變更');
    const mappings=[];
    rows.forEach((r,i)=>{
     if(!dlg.body.querySelector('[data-lc-check="'+i+'"]').checked)return;
     const searched=dlg.body.querySelector('[data-lc-search="'+i+'"]').value.trim();
     const searchedId=searched.match(/\((fedb-[A-Za-z0-9_-]+)\)\s*$/)?.[1];
     const target=searchedId||dlg.body.querySelector('[data-lc-target="'+i+'"]').value;
     if(target==='__keep__')mappings.push({fromId:r.exercise.id,fromName:r.exercise.name,action:'keep',confidence:r.confidence});
     else{
      const cand=r.candidates.find(c=>c.id===target)
       ||(()=>{const f=fedbRows.find(x=>x.id===target);return f?{zhName:zhByEnId[f.externalSource?.id]?.zh,name:f.name}:null;})();
      mappings.push({fromId:r.exercise.id,fromName:r.exercise.name,toId:target,
       toName:cand?.zhName||cand?.name||target,action:'migrate',confidence:r.confidence});
     }
    });
    if(!mappings.length)throw Error('請至少勾選一個動作');
    if(existing.status?.state==='done'&&!confirm('會員已完成上一版遷移。發布新計畫會要求她再執行一次，確定？'))return;
    if(!confirm('發布遷移計畫（'+mappings.length+' 個動作）給指定會員？\n她登入後會看到提示並自行確認，紀錄先備份再遷移；「保留」的定義會先同步到私有分享區。'))return;
    // Keep rows: publish definitions to the private shared collection first,
    // so deleting them from the public shards later cannot orphan her view.
    const keepRows=mappings.filter(m=>m.action==='keep');
    for(let i=0;i<keepRows.length;i+=150){
     const batch=sdk.writeBatch(sdk.db);
     for(const m of keepRows.slice(i,i+150)){
      const def=staticRows.get(m.fromId);
      batch.set(sdk.doc(sdk.db,'memberSharedExercises',m.fromId),withoutHistory({...def,id:m.fromId}));
     }
     await batch.commit();
    }
    const plan={version:LEGACY_PLAN_ID,createdAt:new Date().toISOString(),mappings,
     deleteIds:mappings.map(m=>m.fromId)};
    await sdk.setDoc(sdk.doc(sdk.db,'memberMigrations',LEGACY_PLAN_ID),plan);
    // A fresh plan invalidates the previous completion status.
    await sdk.setDoc(sdk.doc(sdk.db,'memberMigrations',LEGACY_STATUS_ID),
     {state:'pending',planCreatedAt:plan.createdAt,updatedAt:new Date().toISOString()});
    legacyPlanState={plan,status:{state:'pending'}};
    dlg.close();
    status('已發布舊動作遷移計畫（'+mappings.length+' 個），等會員登入確認執行');
    window.StrengthApp?.notifySyncError?.('遷移計畫已發布，等會員確認執行');
   }catch(e){status('發布遷移計畫未完成：'+errorText(e));window.StrengthApp?.notifySyncError?.(e.message);}
  };
  return {hidden:rows.length,plan:existing.plan,memberStatus:existing.status};
 }finally{repairingPublic=false;writing=false;roleUI();}
}
// ---- stage B: member-side migration ----
async function legacyCleanupMemberCheck(){
 return; // retired with the public catalog
 if(!user||isAdmin)return;
 const uid=user.uid,g=generation;
 try{
  const {plan,status:st}=await lcReadPlanAndStatus();
  if(g!==generation||user?.uid!==uid)return;
  legacyPlanState={plan,status:st};
  roleUI();
  if(plan&&st?.state!=='done'&&st?.planCreatedAt===plan.createdAt)
   status('有舊動作整理計畫待確認：點帳號選單「整理舊動作（換公用庫版本）」，紀錄會保留');
 }catch(e){
  // permission-denied is expected for every non-designated account.
  if(e?.code!=='permission-denied')console.error('Legacy cleanup plan',e?.code||e?.message);
 }
}
async function legacyCleanupMemberRun(){
 throw publicRetiredError();
 if(!user||isAdmin)throw Error('請以會員帳號登入');
 if(!isReady()||writing||pendingPersonal.size||pendingRecords.size)throw Error('請等待同步完成再執行整理');
 const uid=user.uid,g=generation,active=()=>g===generation&&user?.uid===uid&&!isAdmin;
 const {plan,status:st}=await lcReadPlanAndStatus();
 if(!active())throw Error('帳號已變更');
 if(!plan)throw Error('目前沒有待執行的整理計畫');
 if(st?.state==='done'&&st?.planCreatedAt===plan.createdAt){status('舊動作整理已完成，無須重複執行');return {done:true,already:true};}
 const mappings=(plan.mappings||[]).filter(m=>m&&validThumbnailId(m.fromId));
 const migrateRows=mappings.filter(m=>m.action==='migrate');
 const lines=migrateRows.map(m=>'・'+(m.fromName||m.fromId)+' → '+(m.toName||m.toId)).join('\n');
 const keepCount=mappings.length-migrateRows.length;
 const dlg=lcDialog('整理舊動作（換成公用庫版本）',
  '<p>管理員已把部分舊自新增動作換成公用庫版本。按下確認後，你在舊動作下的'
  +'訓練紀錄、清單與圖片設定會搬到對應的公用庫動作，<strong>紀錄內容不會遺失</strong>；'
  +'執行前會先在你的帳號下寫入一份備份，失敗可回復。</p>'
  +(lines?'<pre style="white-space:pre-wrap;background:#f8fafc;border-radius:10px;padding:10px">'+lcEsc(lines)+'</pre>':'')
  +(keepCount?'<p class="muted">另有 '+keepCount+' 個動作保留原定義（改由私有分享區提供），你的資料不動。</p>':'')
  +'<div style="display:flex;gap:8px;margin-top:12px">'
  +'<button type="button" class="btn small primary" data-lc-run>備份並開始整理</button>'
  +'<button type="button" class="btn small" data-lc-close>稍後再說</button></div>');
 dlg.body.querySelector('[data-lc-close]').onclick=()=>dlg.close();
 return await new Promise(resolve=>{
  dlg.body.querySelector('[data-lc-run]').onclick=async()=>{
   dlg.close();
   try{resolve(await lcExecuteMemberMigration(plan,mappings,active,uid));}
   catch(e){status('舊動作整理未完成：'+errorText(e));window.StrengthApp?.notifySyncError?.(e.message);resolve(null);}
  };
 });
}
async function lcExecuteMemberMigration(plan,mappings,active,uid){
 writing=true;roleUI();
 try{
  // Read authoritative server state; local maps may lag pending listeners.
  const [recordSnap,personalSnap,settingsSnap]=await Promise.all([
   serverDocs(sdk.collection(sdk.db,'users',uid,'records')),
   serverDocs(sdk.collection(sdk.db,'users',uid,'personalExercises')),
   serverDocs(sdk.collection(sdk.db,'users',uid,'settings'))]);
  if(!active())throw Error('帳號已變更');
  const state={
   records:new Map(recordSnap.docs.map(d=>[d.id,Array.isArray(d.data()?.history)?d.data().history:[]])),
   personal:new Map(personalSnap.docs.map(d=>[d.id,{...d.data(),id:d.id}])),
   galleries:new Map(settingsSnap.docs.filter(d=>d.id.startsWith(thumbnailPrefix))
     .map(d=>[d.id.slice(thumbnailPrefix.length),normalizeGallery(d.data())])),
   lists:normalizeLists(settingsSnap.docs.find(d=>d.id===listDocId)?.data()),
   folderOrder:normalizeFolderOrder(settingsSnap.docs.find(d=>d.id===listDocId)?.data())};
  const storedLists=settingsSnap.docs.find(d=>d.id===listDocId)?.data()||{};
  
// ---- public catalog thumbnail sync (pure helpers, unit-tested) ----
// Candidate image: the source gallery's cover (or first image), falling
// back to the gallery captured in an earlier migration backup (covers the
// case where the personal gallery already moved in a previous run).
function admSafeThumbUrl(value){
 if(typeof value!=='string'||value.length>140000)return '';
 if(/^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(value))return value;
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:'';}catch{return '';}
}
function admGalleryCoverUrl(gallery){
 const images=Array.isArray(gallery?.images)?gallery.images:[];
 const coverId=typeof gallery?.cover==='string'&&gallery.cover.startsWith('personal:')
  ?gallery.cover.slice('personal:'.length):'';
 const picked=images.find(x=>x.id===coverId)||images[0];
 return admSafeThumbUrl(picked?.url);
}
function admPublicThumbPlan(state,mappings,publicDocs){
 return mappings.map(m=>{
  const url=admGalleryCoverUrl(state.galleries.get(m.fromId))
   ||admGalleryCoverUrl(state.backupGalleries?.get(m.fromId));
  const doc=publicDocs?.get(m.toId);
  let action;
  if(!url)action='none';
  else if(!doc)action='unknown';
  else if(!doc.exists)action='missing';
  else if(doc.thumbnailUrl===url)action='already';
  else action='update';
  return {fromId:m.fromId,toId:m.toId,url,action,
   previousPresent:Boolean(doc?.exists&&doc.thumbnailUrl)};
 });
}
// Runs the planned public updates through io.update(row), which must back
// up the previous public value and patch only thumbnailUrl. A failure on
// one item is reported and never stops the others or the record migration;
// rerunning is idempotent (already-updated rows come back 'already').
async function admUpdatePublicThumbs(plan,io){
 const results=[];
 for(const row of plan){
  if(row.action==='none'||row.action==='already'||row.action==='missing'){
   results.push({fromId:row.fromId,toId:row.toId,action:row.action,
    previousPresent:row.previousPresent});continue;
  }
  try{
   const action=await io.update(row);
   results.push({fromId:row.fromId,toId:row.toId,action,
    previousPresent:row.previousPresent});
  }catch(e){
   if(e?.message==='帳號已變更')throw e;
   results.push({fromId:row.fromId,toId:row.toId,action:'failed',
    previousPresent:row.previousPresent,error:String(e?.message||e)});
  }
 }
 return results;
}
// Backup first, verified by read-back; never overwrite an existing backup
  // for the same plan (it holds the true pre-migration originals).
  const backupRef=sdk.doc(sdk.db,'users',uid,'settings',LEGACY_BACKUP_ID);
  const existingBackup=await serverDoc(backupRef);
  if(!active())throw Error('帳號已變更');
  if(!existingBackup.exists()||existingBackup.data()?.planCreatedAt!==plan.createdAt){
   const payload={...lcBackupPayload(state,mappings,plan.version),planCreatedAt:plan.createdAt};
   if(new TextEncoder().encode(JSON.stringify(payload)).length>950000)
    throw Error('備份資料過大，已中止整理（原資料未變更），請聯絡管理員');
   await sdk.setDoc(backupRef,payload);
   const verify=await serverDoc(backupRef);
   if(!verify.exists()||verify.data()?.planCreatedAt!==plan.createdAt)
    throw Error('備份寫入未確認，已中止整理（原資料未變更）');
  }
  const {writes,report}=lcComputeMigration(state,mappings);
  const ops=[];
  for(const [id,v] of Object.entries(writes.records))
   ops.push(['records',id,v]);
  for(const [id,v] of Object.entries(writes.personal))
   ops.push(['personalExercises',id,v]);
  for(const [id,v] of Object.entries(writes.galleries))
   ops.push(['settings',thumbnailPrefix+id,v]);
  for(let i=0;i<ops.length;i+=150){
   if(!active())throw Error('帳號已變更，整理中斷；備份保留，可重新執行續完');
   const batch=sdk.writeBatch(sdk.db);
   for(const [collection,id,v] of ops.slice(i,i+150)){
    const ref=sdk.doc(sdk.db,'users',uid,collection,id);
    if(v===null)batch.delete(ref);else batch.set(ref,v);
   }
   await batch.commit();
   status('舊動作整理中：'+Math.min(ops.length,i+150)+'／'+ops.length+' 筆');
  }
  if(writes.lists){
   if(!active())throw Error('帳號已變更，整理中斷；備份保留，可重新執行續完');
   await sdk.setDoc(sdk.doc(sdk.db,'users',uid,'settings',listDocId),
    {...storedLists,lists:writes.lists,folderOrder:state.folderOrder});
  }
  const doneStatus={state:'done',planCreatedAt:plan.createdAt,
   completedAt:new Date().toISOString(),report,backupDoc:LEGACY_BACKUP_ID};
  await sdk.setDoc(sdk.doc(sdk.db,'memberMigrations',LEGACY_STATUS_ID),doneStatus);
  legacyPlanState={plan,status:doneStatus};
  status('舊動作整理完成：遷移 '+report.migrated.length+' 個動作、'
   +report.recordEntries+' 筆紀錄（去重 '+report.deduped+' 筆），備份已保留');
  refresh(true);window.StrengthApp?.refreshLists?.();window.StrengthApp?.refreshThumbnails?.();
  return {done:true,report};
 }finally{writing=false;roleUI();}
}

/* Admin's own duplicates -> public DB (16 fixed mappings: 9 A-class exact
 * duplicates plus 7 B-class variants the admin confirmed replacing; the
 * variant notes live in his own description and ride along as a personal
 * override).
 * Records move verbatim (merge + date sort + exact dedupe only), thumbnails
 * move unless the target already has a gallery, and (admin's explicit
 * request) the source cover thumbnail is also published to the public
 * catalog row's thumbnailUrl field (a new field; the catalog previously
 * had no image field, display thumbnails came from static AI assets plus
 * personal galleries). The previous public value is backed up per item
 * before overwriting, and public-thumbnail failures never fail the record
 * migration. The admin's own
 * description/videoUrl are carried into a personal override of the public
 * row (never into the public catalog or memberSharedExercises). Old
 * definitions are NOT deleted; they become unreferenced/hidden and can go
 * through the legacy-cleanup flow later. The member's data is untouched. */
const ADM_DUP16_VERSION='admin-dup16-v1';
// New backup/status docs: existing admin-dup9-v1-backup and
// admin-dup13-v1-backup (from earlier runs) are never touched or
// overwritten; they keep the true originals for those subsets, while this
// backup captures the current state of all 16.
const ADM_DUP16_BACKUP_ID='admin-dup16-v1-backup';
const ADM_DUP16_STATUS_ID='admin-dup16-v1-status';
const ADM_DUP16_MAPPINGS=[
 {fromId:'excel-16',fromName:'反向捲腹',toId:'fedb-Reverse_Crunch',toName:'反向捲腹'},
 {fromId:'excel-31',fromName:'坐姿滑輪下拉',toId:'fedb-Wide-Grip_Lat_Pulldown',toName:'寬握高位下拉'},
 {fromId:'excel-36',fromName:'戰繩',toId:'fedb-Battling_Ropes',toName:'戰繩'},
 {fromId:'excel-6',fromName:'下斜板反向捲腹',toId:'fedb-Decline_Reverse_Crunch',toName:'下斜反向捲腹'},
 {fromId:'excel-60',fromName:'Cable 單手划船',toId:'fedb-Seated_One-arm_Cable_Pulley_Rows',toName:'坐姿單臂Cable滑輪划船'},
 {fromId:'excel-61',fromName:'單手中三角啞鈴側平舉',toId:'fedb-One-Arm_Side_Laterals',toName:'單臂側向側平舉'},
 {fromId:'excel-65',fromName:'15 度上斜啞鈴飛鳥',toId:'fedb-Incline_Dumbbell_Flyes',toName:'上斜啞鈴飛鳥'},
 {fromId:'excel-73',fromName:'上斜椅啞鈴划船',toId:'fedb-Dumbbell_Incline_Row',toName:'啞鈴上斜划船'},
 {fromId:'excel-80',fromName:'伏地挺身',toId:'fedb-Pushups',toName:'伏地挺身'},
 {fromId:'excel-41',fromName:'槓鈴深蹲',toId:'fedb-Barbell_Squat',toName:'槓鈴深蹲'},
 {fromId:'excel-42',fromName:'啞鈴深蹲',toId:'fedb-Dumbbell_Squat',toName:'啞鈴深蹲'},
 {fromId:'excel-43',fromName:'硬舉',toId:'fedb-Barbell_Deadlift',toName:'槓鈴硬舉'},
 {fromId:'excel-50',fromName:'45度腿推機(寬踩位)',toId:'fedb-Leg_Press',toName:'倒蹬機腿舉'},
 {fromId:'excel-56',fromName:'雙手持啞鈴弓箭步行走',toId:'fedb-Dumbbell_Lunges',toName:'啞鈴箭步蹲'},
 {fromId:'excel-59',fromName:'斜 15 度啞鈴胸推',toId:'fedb-Incline_Dumbbell_Press',toName:'上斜啞鈴臥推'},
 {fromId:'excel-62',fromName:'45 度斜板啞鈴二頭彎舉＋站立二頭彎舉',toId:'fedb-Incline_Dumbbell_Curl',toName:'上斜啞鈴彎舉'}];
// ---- pure helpers (unit-tested in tests/admin-dup9.cjs) ----
function admComputeMigration(state,mappings,staticRows){
 const records=new Map(state.records),personal=new Map(state.personal);
 const galleries=new Map(state.galleries);
 let lists=copy(state.lists||[]);
 const writes={records:{},personal:{},galleries:{},lists:null};
 const report={rows:[],recordEntries:0,deduped:0,conflicts:[]};
 for(const m of mappings){
  const row={fromId:m.fromId,toId:m.toId,records:0,deduped:0,
   gallery:'none',content:'none',listReplaced:false,skipped:[]};
  const oldHist=records.get(m.fromId)||[],newHist=records.get(m.toId)||[];
  if(oldHist.length){
   const mergedHist=lcMergeHistory(oldHist,newHist);
   row.deduped=oldHist.length+newHist.length-mergedHist.length;
   row.records=oldHist.length;
   writes.records[m.toId]={history:mergedHist};
   writes.records[m.fromId]=null;
   records.set(m.toId,mergedHist);records.delete(m.fromId);
  }else if(records.has(m.fromId)){
   writes.records[m.fromId]=null;records.delete(m.fromId);
  }
  report.recordEntries+=row.records;report.deduped+=row.deduped;
  let listChanged=false;
  lists=lists.map(folder=>{
   if(!folder.exerciseIds?.includes(m.fromId))return folder;
   listChanged=true;row.listReplaced=true;
   return {...folder,exerciseIds:[...new Set(folder.exerciseIds.map(id=>id===m.fromId?m.toId:id))]};
  });
  if(listChanged)writes.lists=lists;
  const oldGallery=galleries.get(m.fromId);
  if(oldGallery&&(oldGallery.images?.length||oldGallery.cover||oldGallery.hiddenSystem?.length)){
   const targetGallery=galleries.get(m.toId);
   const targetHas=targetGallery&&(targetGallery.images?.length||targetGallery.cover||targetGallery.hiddenSystem?.length);
   if(targetHas){
    row.gallery='conflict';row.skipped.push('gallery-conflict-kept-target');
    report.conflicts.push({id:m.fromId,reason:'gallery-conflict-kept-target'});
   }else{
    writes.galleries[m.toId]=copy(oldGallery);
    writes.galleries[m.fromId]=null;
    galleries.set(m.toId,copy(oldGallery));galleries.delete(m.fromId);
    row.gallery='moved';
   }
  }
  // Admin's own description/video: effective source definition is his
  // personal copy when present (and not a hidden marker), else the static
  // legacy definition. Carried into a personal override of the public row.
  const oldDef=personal.get(m.fromId);
  const sourceDef=(oldDef&&oldDef._cfitHidden!==true)?oldDef:staticRows.get(m.fromId);
  const description=typeof sourceDef?.description==='string'?sourceDef.description:'';
  const videoUrl=typeof sourceDef?.videoUrl==='string'?sourceDef.videoUrl:'';
  const targetDef=personal.get(m.toId);
  if(oldDef?._cfitHidden===true){
   writes.personal[m.fromId]=null;personal.delete(m.fromId);
   row.skipped.push('hidden-marker-not-carried');
  }
  if(description||videoUrl){
   if(targetDef&&targetDef._cfitHidden!==true){
    if((targetDef.description||'')===description&&(targetDef.videoUrl||'')===videoUrl){
     row.content='already';
     if(oldDef&&oldDef._cfitHidden!==true){
      writes.personal[m.fromId]=null;personal.delete(m.fromId);
     }
    }else{
     row.content='conflict';row.skipped.push('personal-override-kept-target');
     report.conflicts.push({id:m.fromId,reason:'personal-override-kept-target'});
    }
   }else{
    const base=staticRows.get(m.toId);
    if(!base){row.content='conflict';row.skipped.push('target-definition-missing');
     report.conflicts.push({id:m.fromId,reason:'target-definition-missing'});}
    else{
     const override={...copy(base),id:m.toId,description,videoUrl};
     delete override._cfitHidden;delete override.history;delete override.rpe;
     writes.personal[m.toId]=override;personal.set(m.toId,override);
     if(oldDef&&oldDef._cfitHidden!==true){
      writes.personal[m.fromId]=null;personal.delete(m.fromId);
     }
     row.content='moved';
    }
   }
  }else if(oldDef&&oldDef._cfitHidden!==true){
   // Personal copy with no description/video: keep it, never discard edits.
   row.skipped.push('personal-definition-kept-no-content');
  }
  report.rows.push(row);
 }
 return {writes,report};
}

// ---- public catalog thumbnail sync (pure helpers, unit-tested) ----
// Candidate image: the source gallery's cover (or first image), falling
// back to the gallery captured in an earlier migration backup (covers the
// case where the personal gallery already moved in a previous run).
function admSafeThumbUrl(value){
 if(typeof value!=='string'||value.length>140000)return '';
 if(/^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(value))return value;
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:'';}catch{return '';}
}
function admGalleryCoverUrl(gallery){
 const images=Array.isArray(gallery?.images)?gallery.images:[];
 const coverId=typeof gallery?.cover==='string'&&gallery.cover.startsWith('personal:')
  ?gallery.cover.slice('personal:'.length):'';
 const picked=images.find(x=>x.id===coverId)||images[0];
 return admSafeThumbUrl(picked?.url);
}
function admPublicThumbPlan(state,mappings,publicDocs){
 return mappings.map(m=>{
  const url=admGalleryCoverUrl(state.galleries.get(m.fromId))
   ||admGalleryCoverUrl(state.backupGalleries?.get(m.fromId));
  const doc=publicDocs?.get(m.toId);
  let action;
  if(!url)action='none';
  else if(!doc)action='unknown';
  else if(!doc.exists)action='missing';
  else if(doc.thumbnailUrl===url)action='already';
  else action='update';
  return {fromId:m.fromId,toId:m.toId,url,action,
   previousPresent:Boolean(doc?.exists&&doc.thumbnailUrl)};
 });
}
// Runs the planned public updates through io.update(row), which must back
// up the previous public value and patch only thumbnailUrl. A failure on
// one item is reported and never stops the others or the record migration;
// rerunning is idempotent (already-updated rows come back 'already').
async function admUpdatePublicThumbs(plan,io){
 const results=[];
 for(const row of plan){
  if(row.action==='none'||row.action==='already'||row.action==='missing'){
   results.push({fromId:row.fromId,toId:row.toId,action:row.action,
    previousPresent:row.previousPresent});continue;
  }
  try{
   const action=await io.update(row);
   results.push({fromId:row.fromId,toId:row.toId,action,
    previousPresent:row.previousPresent});
  }catch(e){
   if(e?.message==='帳號已變更')throw e;
   results.push({fromId:row.fromId,toId:row.toId,action:'failed',
    previousPresent:row.previousPresent,error:String(e?.message||e)});
  }
 }
 return results;
}
// Backup first, verified by read-back; an existing backup is never
// overwritten (it holds the true pre-migration originals). Any failure
// throws before a single migration write happens.
async function admBackupFirst(io,payload){
 const existing=await io.read();
 if(existing)return {created:false};
 if(new TextEncoder().encode(JSON.stringify(payload)).length>950000)
  throw Error('備份資料過大，已中止遷移（原資料未變更）');
 await io.write(payload);
 const verify=await io.read();
 if(!verify||verify.planVersion!==payload.planVersion)
  throw Error('備份寫入未確認，已中止遷移（原資料未變更）');
 return {created:true};
}
async function admReadState(uid){
 const [recordSnap,personalSnap,settingsSnap,staticRows,publicSnaps]=await Promise.all([
  serverDocs(sdk.collection(sdk.db,'users',uid,'records')),
  serverDocs(sdk.collection(sdk.db,'users',uid,'personalExercises')),
  serverDocs(sdk.collection(sdk.db,'users',uid,'settings')),
  getPublishedCatalog(),
  Promise.all(ADM_DUP16_MAPPINGS.map(m=>
   serverDoc(sdk.doc(sdk.db,'catalog','exercises','items',m.toId)).catch(()=>null)))]);
 const state={
  records:new Map(recordSnap.docs.map(d=>[d.id,Array.isArray(d.data()?.history)?d.data().history:[]])),
  personal:new Map(personalSnap.docs.map(d=>[d.id,{...d.data(),id:d.id}])),
  galleries:new Map(settingsSnap.docs.filter(d=>d.id.startsWith(thumbnailPrefix))
    .map(d=>[d.id.slice(thumbnailPrefix.length),normalizeGallery(d.data())])),
  lists:normalizeLists(settingsSnap.docs.find(d=>d.id===listDocId)?.data()),
  folderOrder:normalizeFolderOrder(settingsSnap.docs.find(d=>d.id===listDocId)?.data())};
 const storedLists=settingsSnap.docs.find(d=>d.id===listDocId)?.data()||{};
 // Source galleries captured by earlier migration backups (newest first),
 // so the public thumbnail can still be published on a rerun after the
 // personal gallery already moved.
 state.backupGalleries=new Map();
 for(const backupId of ['admin-dup9-v1-backup','admin-dup13-v1-backup',ADM_DUP16_BACKUP_ID]){
  const payload=settingsSnap.docs.find(d=>d.id===backupId)?.data();
  for(const [id,g] of Object.entries(payload?.galleries||{}))
   state.backupGalleries.set(id,normalizeGallery(g));
 }
 const publicDocs=new Map(ADM_DUP16_MAPPINGS.map((m,i)=>{
  const snap=publicSnaps[i];
  return [m.toId,snap?{exists:snap.exists(),
   thumbnailUrl:typeof snap.data()?.thumbnailUrl==='string'?snap.data().thumbnailUrl:''}:null];
 }));
 return {state,staticRows,storedLists,publicDocs};
}
async function admExecuteDup16(active,uid){
 writing=true;roleUI();
 try{
  const {state,staticRows,storedLists,publicDocs}=await admReadState(uid);
  if(!active())throw Error('帳號已變更');
  for(const m of ADM_DUP16_MAPPINGS)
   if(!staticRows.has(m.fromId)||!staticRows.has(m.toId))
    throw Error('對應動作不存在於 catalog：'+m.fromId+' → '+m.toId+'，已中止（原資料未變更）');
  const backupRef=sdk.doc(sdk.db,'users',uid,'settings',ADM_DUP16_BACKUP_ID);
  await admBackupFirst({
   read:async()=>{const s=await serverDoc(backupRef);return s.exists()?s.data():null;},
   write:payload=>sdk.setDoc(backupRef,payload)},
   lcBackupPayload(state,ADM_DUP16_MAPPINGS,ADM_DUP16_VERSION));
  if(!active())throw Error('帳號已變更，遷移中斷；備份保留，可重新執行續完');
  const {writes,report}=admComputeMigration(state,ADM_DUP16_MAPPINGS,staticRows);
  const ops=[];
  for(const [id,v] of Object.entries(writes.records))ops.push(['records',id,v]);
  for(const [id,v] of Object.entries(writes.personal))ops.push(['personalExercises',id,v]);
  for(const [id,v] of Object.entries(writes.galleries))ops.push(['settings',thumbnailPrefix+id,v]);
  for(let i=0;i<ops.length;i+=150){
   if(!active())throw Error('帳號已變更，遷移中斷；備份保留，可重新執行續完');
   const batch=sdk.writeBatch(sdk.db);
   for(const [collection,id,v] of ops.slice(i,i+150)){
    const ref=sdk.doc(sdk.db,'users',uid,collection,id);
    if(v===null)batch.delete(ref);else batch.set(ref,v);
   }
   await batch.commit();
   status('16 個重複自新增換公用庫中：'+Math.min(ops.length,i+150)+'／'+ops.length+' 筆');
  }
  if(writes.lists){
   if(!active())throw Error('帳號已變更，遷移中斷；備份保留，可重新執行續完');
   await sdk.setDoc(sdk.doc(sdk.db,'users',uid,'settings',listDocId),
    {...storedLists,lists:writes.lists,folderOrder:state.folderOrder});
  }
  // Publish source cover thumbnails to the public catalog rows. Each item
  // is one transaction: back up the previous thumbnailUrl (per-item backup
  // doc, never overwritten), patch only thumbnailUrl, bump the revision so
  // guests/members refresh. Failures are reported, never fail the records.
  const thumbPlan=admPublicThumbPlan(state,ADM_DUP16_MAPPINGS,publicDocs);
  report.publicThumbs=await admUpdatePublicThumbs(thumbPlan,{update:async row=>{
   if(!active())throw Error('帳號已變更');
   const ref=sdk.doc(sdk.db,'catalog','exercises','items',row.toId);
   const backupRef=sdk.doc(sdk.db,'users',uid,'settings','admin-dup16-public-thumb-'+row.toId);
   const metaRef=sdk.doc(sdk.db,'catalog','exercises');
   return await sdk.runTransaction(sdk.db,async tx=>{
    const [snap,backupSnap]=await Promise.all([tx.get(ref),tx.get(backupRef)]);
    if(!active())throw Error('帳號已變更');
    if(!snap.exists())return 'missing';
    const current=typeof snap.data()?.thumbnailUrl==='string'?snap.data().thumbnailUrl:'';
    if(!backupSnap.exists())tx.set(backupRef,{planVersion:'admin-dup16-public-thumb-v1',
     fromId:row.fromId,toId:row.toId,hadThumbnailUrl:Object.hasOwn(snap.data(),'thumbnailUrl'),
     thumbnailUrl:current||null,createdAt:new Date().toISOString()});
    if(current===row.url)return 'already';
    tx.set(ref,{thumbnailUrl:row.url},{merge:true});
    tx.set(metaRef,{exerciseRevisions:{[row.toId]:crypto.randomUUID()}},{merge:true});
    return 'updated';
   });
  }});
  report.rows.forEach((r,i)=>{r.publicThumb=report.publicThumbs[i].action;});
  const publicUpdated=report.publicThumbs.filter(r=>r.action==='updated').length;
  const doneStatus={state:'done',version:ADM_DUP16_VERSION,
   completedAt:new Date().toISOString(),report,backupDoc:ADM_DUP16_BACKUP_ID};
  await sdk.setDoc(sdk.doc(sdk.db,'users',uid,'settings',ADM_DUP16_STATUS_ID),doneStatus);
  status('已把 16 個重複自新增換成公用庫：遷移 '+report.recordEntries
   +' 筆紀錄（去重 '+report.deduped+' 筆），紀錄內容未修改，備份已保留'
   +'；公用庫縮圖更新 '+publicUpdated+' 個');
  refresh(true);window.StrengthApp?.refreshLists?.();window.StrengthApp?.refreshThumbnails?.();
  return {done:true,report};
 }finally{writing=false;roleUI();}
}

/* Personal library consolidation (owner daily mode only): copy every
 * exercise the owner has ever trained into users/{uid}/personalExercises
 * under its ORIGINAL id, so the definitions survive public-catalog
 * retirement. Preview is read-only; execution needs explicit confirm,
 * writes a verified backup first, completes+marks existing unmarked
 * personal overrides (their fields win), and never touches records or
 * other members. Hidden markers are never resurrected. Owner quota is
 * unlimited (exerciseLimit()===Infinity), so no quota change is made. */
const PERSONAL_LIBRARY_BACKUP_ID='personal-library-v1-backup';
// ---- pure planning helper (unit-tested) ----
// records/personal/catalog: Maps; currentCustomIds: array/Set of ids already
// shown in the folder. Trained ids already marked _cfitPersonalCopy are done;
// trained ids with an unmarked personal override are planned as 'mark'
// (complete + mark so they enter the folder and survive public-DB deletion);
// trained ids with no personal doc are planned as 'add'. Hidden markers are
// reported separately and never resurrected.
function plPlan(records,personal,catalog,currentCustomIds){
 const trained=[],alreadyMarked=[],hidden=[],planned=[],missing=[];
 const inFolder=new Set(currentCustomIds||[]);
 let totalEntries=0;
 for(const [id,history] of records){
  const count=Array.isArray(history)?history.length:0;
  if(!count)continue;
  totalEntries+=count;
  trained.push(id);
  const own=personal.get(id);
  if(own?._cfitHidden===true){hidden.push({id,entries:count});continue;}
  if(own?._cfitPersonalCopy===true){alreadyMarked.push(id);continue;}
  const def=catalog.get(id)||own;
  const name=(def&&typeof def.name==='string'&&def.name.trim())?def.name:(own&&typeof own.name==='string'&&own.name.trim()?own.name:null);
  if(name)planned.push({id,name,entries:count,kind:own?'mark':'add'});
  else missing.push({id,entries:count});
 }
 const byName=(a,b)=>String(a.name||a.id).localeCompare(String(b.name||b.id),'zh-Hant');
 planned.sort(byName);missing.sort(byName);hidden.sort(byName);
 const addCount=planned.filter(r=>r.kind==='add').length;
 const markCount=planned.length-addCount;
 const folderBefore=currentCustomIds?inFolder.size:null;
 const folderAfter=folderBefore===null?null:folderBefore+planned.filter(r=>!inFolder.has(r.id)).length;
 return {trained,alreadyMarked,hidden,planned,missing,totalEntries,addCount,markCount,folderBefore,folderAfter};
}
function plDefinitionCopy(id,def){
 const row=withoutHistory({...copy(def),id});
 delete row._cfitHidden;
 row._cfitPersonalCopy=true;
 row._cfitSourceId=id;
 return row;
}
// Complete an existing personal override for standalone use: full catalog
// definition underneath, existing personal fields win, then mark as copy.
function plMergedCopy(id,catalogDef,existing){
 const row={...withoutHistory(copy(catalogDef||{})),...withoutHistory(copy(existing||{})),id};
 delete row._cfitHidden;
 row._cfitPersonalCopy=true;
 row._cfitSourceId=id;
 return row;
}
async function personalLibraryRun(){
 if(!ownerWorkspace()||canManagePublic()||!isReady()||repairingPublic||writing||pendingShared.size||pendingPersonal.size||pendingRecords.size)
  throw Error('請切回日常訓練模式並等待同步完成，再整理個人動作庫');
 const g=generation,uid=user.uid,active=()=>g===generation&&user?.uid===uid&&ownerWorkspace()&&!canManagePublic();
 const catalog=new Map([...merged(shared,pendingShared),...ownerCatalog()]);
 const personalNow=merged(personal,pendingPersonal);
 const plan=plPlan(merged(records,pendingRecords),personalNow,catalog,customIds()||[]);
 const publicBase=merged(shared,pendingShared);
 const listHtml=rows=>rows.length
  ?'<div style="max-height:38vh;overflow:auto;border:1px solid #edf0f5;border-radius:10px;padding:8px">'
   +rows.map(r=>'<div style="display:flex;justify-content:space-between;gap:12px;padding:3px 2px"><span><strong>'+lcEsc(r.name||r.id)+'</strong> <small class="muted">'+lcEsc(r.id)+'</small></span><small class="muted">'+r.entries+' 筆紀錄'+(r.kind?'・'+(r.kind==='mark'?'補標記完整化':'新增'):'')+'</small></div>').join('')
   +'</div>'
  :'<p class="muted">（無）</p>';
 const dlg=lcDialog('整理個人動作庫（訓練過的動作）',
  '<p>掃描全部歷史紀錄（不限日期）：曾訓練 <strong>'+plan.trained.length+'</strong> 個動作、共 '+plan.totalEntries+' 筆紀錄；'
  +'已標記為個人副本 <strong>'+plan.alreadyMarked.length+'</strong> 個；'
  +'預計新增 <strong>'+plan.addCount+'</strong> 個、補標記完整化 <strong>'+plan.markCount+'</strong> 個'
  +'（既有個人版本欄位優先，只補齊完整定義並加標記，不覆蓋你的修改），'
  +'全部保留原始 ID，之後舊公用庫砍掉重做仍可獨立使用。'
  +'訓練紀錄、重量／組數／次數／RPE／時間與其他會員資料都不會修改。</p>'
  +'<p class="muted">「新增動作」資料夾目前 '+plan.folderBefore+' 個，執行後預計 '+plan.folderAfter+' 個；'
  +'你的帳號配額為無上限，不需調整配額。'
  +'執行前會先寫入備份（settings/'+PERSONAL_LIBRARY_BACKUP_ID+'）並讀回驗證，失敗即中止。</p>'
  +'<h4 style="margin:12px 0 6px">預計處理（'+plan.planned.length+'：新增 '+plan.addCount+'＋補標記完整化 '+plan.markCount+'）</h4>'+listHtml(plan.planned)
  +(plan.hidden.length?'<h4 style="margin:12px 0 6px">已隱藏、不復活（'+plan.hidden.length+'，紀錄保留不動）</h4>'+listHtml(plan.hidden):'')
  +(plan.missing.length?'<h4 style="margin:12px 0 6px">找不到動作定義、無法新增（'+plan.missing.length+'，紀錄保留不動）</h4>'+listHtml(plan.missing):'')
  +'<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">'
  +'<button type="button" class="btn small primary" data-pl-run '+(plan.planned.length?'':'disabled')+'>備份並加入個人動作庫</button>'
  +'<button type="button" class="btn small" data-pl-close>取消</button></div>');
 dlg.body.querySelector('[data-pl-close]').onclick=()=>dlg.close();
 const runBtn=dlg.body.querySelector('[data-pl-run]');
 if(!runBtn||!plan.planned.length)return {planned:0,trained:plan.trained.length,missing:plan.missing.length};
 return await new Promise(resolve=>{
  runBtn.onclick=async()=>{
   runBtn.disabled=true;
   try{resolve(await plExecute(plan,catalog,publicBase,active,uid,dlg));}
   catch(e){status('整理個人動作庫未完成：'+errorText(e));window.StrengthApp?.notifySyncError?.(e.message);resolve(null);}
  };
 });
}
async function plExecute(plan,catalog,publicBase,active,uid,dlg){
 repairingPublic=true;writing=true;roleUI();
 try{
  if(!active())throw Error('帳號已變更');
  // Backup first (never overwrite an existing backup on rerun).
  const backupRef=sdk.doc(sdk.db,'users',uid,'settings',PERSONAL_LIBRARY_BACKUP_ID);
  const existingBackup=await serverDoc(backupRef);
  let backupNote='備份已寫入並驗證';
  if(existingBackup.exists()){
   backupNote='沿用先前備份（'+(existingBackup.data()?.createdAt||'時間不明')+'），未覆寫';
  }else{
   const perId={};
   for(const [id,history] of merged(records,pendingRecords))if(Array.isArray(history)&&history.length)perId[id]=history.length;
   const payload={version:'personal-library-v1',createdAt:new Date().toISOString(),
    plannedIds:plan.planned.map(r=>r.id),plannedKinds:Object.fromEntries(plan.planned.map(r=>[r.id,r.kind])),
    existingPersonalIds:[...merged(personal,pendingPersonal).keys()],
    recordsSummary:{perId,totalEntries:plan.totalEntries,trainedCount:plan.trained.length}};
   if(new TextEncoder().encode(JSON.stringify(payload)).length>950000)
    throw Error('備份超過 950KB 安全上限，已中止，未寫入任何個人動作');
   await sdk.setDoc(backupRef,payload);
   const verify=await serverDoc(backupRef);
   if(!verify.exists()||JSON.stringify(verify.data()?.plannedIds)!==JSON.stringify(payload.plannedIds))
    throw Error('備份讀回驗證失敗，已中止，未寫入任何個人動作');
  }
  if(!active())throw Error('帳號已變更');
  // Transaction batches of <=35. 'add': create only if absent. 'mark':
  // re-read doc; skip if already marked or hidden; else merge full public
  // definition under existing personal fields and add the marker.
  let added=0,marked=0;const skipped=[];
  const rows=plan.planned;
  for(let i=0;i<rows.length;i+=35){
   if(!active())throw Error('帳號已變更，已處理 '+(added+marked)+' 個，可重新執行續完');
   const chunk=rows.slice(i,i+35);
   const result=await sdk.runTransaction(sdk.db,async tx=>{
    const refs=chunk.map(r=>sdk.doc(sdk.db,'users',uid,'personalExercises',r.id));
    const snaps=await Promise.all(refs.map(ref=>tx.get(ref)));
    let nAdd=0,nMark=0;const skip=[];
    chunk.forEach((r,j)=>{
     const snap=snaps[j],existing=snap.exists()?{...snap.data(),id:r.id}:null;
     if(existing?._cfitHidden===true||existing?._cfitPersonalCopy===true){skip.push(r.id);return;}
     const baseDef=publicBase.get(r.id)||catalog.get(r.id);
     if(!existing){tx.set(refs[j],plDefinitionCopy(r.id,baseDef));nAdd++;}
     else{tx.set(refs[j],plMergedCopy(r.id,baseDef,existing));nMark++;}
    });
    return {nAdd,nMark,skip};
   });
   added+=result.nAdd;marked+=result.nMark;skipped.push(...result.skip);
   status('整理個人動作庫中：'+Math.min(i+35,rows.length)+'／'+rows.length);
  }
  // Verify from server: planned present AND marked, records unchanged.
  const [personalSnap,recordSnap]=await Promise.all([
   serverDocs(sdk.collection(sdk.db,'users',uid,'personalExercises')),
   serverDocs(sdk.collection(sdk.db,'users',uid,'records'))]);
  const serverPersonal=new Map(personalSnap.docs.map(d=>[d.id,{...d.data(),id:d.id}]));
  const absent=rows.map(r=>r.id).filter(id=>serverPersonal.get(id)?._cfitPersonalCopy!==true);
  const serverEntries=recordSnap.docs.reduce((sum,d)=>sum+(Array.isArray(d.data()?.history)?d.data().history.length:0),0);
  for(const r of rows)if(serverPersonal.has(r.id))personal.set(r.id,serverPersonal.get(r.id));
  refresh();roleUI();
  const folderNow=customCount();
  const report={added,marked,skipped,absent,missing:plan.missing.map(r=>r.id),hidden:plan.hidden.map(r=>r.id),
   folderBefore:plan.folderBefore,folderAfter:folderNow,
   recordsBefore:plan.totalEntries,recordsAfter:serverEntries};
  dlg.close();
  const ok=!absent.length&&serverEntries===plan.totalEntries;
  const done=lcDialog('整理個人動作庫完成',
   '<p>'+lcEsc(backupNote)+'。</p>'
   +'<p>新增 <strong>'+added+'</strong> 個；補標記完整化 <strong>'+marked+'</strong> 個；'
   +'已標記／已隱藏而略過 '+skipped.length+' 個；找不到定義 '+plan.missing.length+' 個（紀錄保留）。</p>'
   +'<p>「新增動作」資料夾：'+plan.folderBefore+' → '+folderNow+' 個。</p>'
   +'<p>驗證：預計處理動作在伺服器上'+(absent.length?'缺少或未標記 '+absent.length+' 個（'+lcEsc(absent.join('、'))+'）':'全部存在且已標記為個人副本')
   +'；訓練紀錄總筆數 '+plan.totalEntries+' → '+serverEntries+(serverEntries===plan.totalEntries?'（未變）':'（不一致，請勿繼續操作並回報）')+'。</p>'
   +(ok?'<p class="muted">全部訓練過的動作已在「新增動作」資料夾，保留原始 ID 與完整定義；重複執行預計處理 0 個。</p>':'')
   +'<div style="margin-top:12px"><button type="button" class="btn small primary" data-pl-done>關閉</button></div>');
  done.body.querySelector('[data-pl-done]').onclick=()=>done.close();
  status('個人動作庫整理完成：新增 '+added+'、補標記 '+marked+'，紀錄 '+serverEntries+' 筆未變');
  return report;
 }finally{repairingPublic=false;writing=false;roleUI();}
}

async function adminDup16Run(){
 throw publicRetiredError();
 if(!ownerWorkspace()||canManagePublic()||!isReady()||repairingPublic||writing||pendingShared.size||pendingPersonal.size||pendingRecords.size)
  throw Error('請切回日常訓練模式並等待同步完成，再執行');
 const g=generation,uid=user.uid,active=()=>g===generation&&user?.uid===uid&&ownerWorkspace()&&!canManagePublic();
 const {state,staticRows,publicDocs}=await admReadState(uid);
 if(!active())throw Error('帳號已變更');
 const {report}=admComputeMigration(state,ADM_DUP16_MAPPINGS,staticRows);
 const galleryLabel={moved:'縮圖搬移',conflict:'縮圖衝突（保留公用庫的，舊的留在備份）',none:'無縮圖'};
 const contentLabel={moved:'說明／影片搬移',already:'說明／影片已在公用庫版',conflict:'說明／影片衝突（保留公用庫版個人覆寫，舊的留在備份）',none:'無說明／影片'};
 const publicThumbPlan=admPublicThumbPlan(state,ADM_DUP16_MAPPINGS,publicDocs);
 const publicThumbLabel={update:'會更新公用庫縮圖',already:'公用庫縮圖已是此圖',none:'無自新增縮圖、不動公用庫',missing:'公用庫文件不存在、略過縮圖',unknown:'公用庫縮圖狀態無法確認、執行時再試',
  updated:'已更新公用庫縮圖',failed:'公用庫縮圖更新失敗（紀錄遷移不受影響，可重跑補上）'};
 const lines=ADM_DUP16_MAPPINGS.map((m,i)=>{
  const r=report.rows[i];
  return '・'+m.fromName+' → '+m.toName+'：紀錄 '+r.records+' 筆'
   +(r.deduped?'（與公用庫完全相同去重 '+r.deduped+' 筆）':'')
   +'、'+galleryLabel[r.gallery]+'、'+contentLabel[r.content]
   +'、'+publicThumbLabel[publicThumbPlan[i].action]
   +(r.listReplaced?'、清單引用替換':'');
 }).join('\n');
 const dlg=lcDialog('把 16 個重複自新增換成公用庫',
  '<p>以下 16 個你自新增的動作會換成公用庫版本（已遷移過的會顯示 0 筆、不會重複處理）：<strong>訓練紀錄內容一字不改</strong>'
  +'（只改掛到公用庫動作下，與既有紀錄合併依日期排序，完全相同的才去重）；'
  +'縮圖搬過去（個人設定已有縮圖時不覆蓋）；原本自新增有縮圖的，封面圖也會'
  +'同步更新到公用庫動作（所有人看得到，原公用庫圖先備份）；你自己打的說明與影片連結寫入公用庫動作的'
  +'個人覆寫（已有個人覆寫時不覆蓋，衝突會列出）；清單引用同步替換。'
  +'執行前先在你的帳號下寫入備份並驗證，失敗就中止、原資料不動。'
  +'舊定義不會刪除，遷移後變成隱藏，會員那邊完全不動。</p>'
  +'<pre style="white-space:pre-wrap;background:#f8fafc;border-radius:10px;padding:10px">'+lcEsc(lines)+'</pre>'
  +'<div style="display:flex;gap:8px;margin-top:12px">'
  +'<button type="button" class="btn small primary" data-adm-run>備份並開始遷移</button>'
  +'<button type="button" class="btn small" data-adm-close>取消</button></div>');
 dlg.body.querySelector('[data-adm-close]').onclick=()=>dlg.close();
 return await new Promise(resolve=>{
  dlg.body.querySelector('[data-adm-run]').onclick=async()=>{
   dlg.close();
   try{
    const result=await admExecuteDup16(active,uid);
    const done=result.report.rows.map((r,i)=>{
     const m=ADM_DUP16_MAPPINGS[i];
     return '・'+m.fromName+' → '+m.toName+'：紀錄 '+r.records+' 筆'
      +(r.deduped?'（去重 '+r.deduped+'）':'')+'、'+galleryLabel[r.gallery]
      +'、'+contentLabel[r.content]+'、'+publicThumbLabel[r.publicThumb||'none']
      +(r.skipped.length?'、略過：'+r.skipped.join('、'):'');
    }).join('\n');
    const reportDlg=lcDialog('遷移完成',
     '<pre style="white-space:pre-wrap;background:#f8fafc;border-radius:10px;padding:10px">'
     +lcEsc(done)+'</pre>'
     +(result.report.conflicts.length
       ?'<p class="muted">衝突項目未覆蓋，舊資料保留在備份（settings/'+ADM_DUP16_BACKUP_ID+'），可之後手動處理。</p>'
       :'<p class="muted">沒有衝突。備份保留在 settings/'+ADM_DUP16_BACKUP_ID+'。</p>')
     +'<div style="display:flex;gap:8px;margin-top:12px">'
     +'<button type="button" class="btn small primary" data-adm-close>關閉</button></div>');
    reportDlg.body.querySelector('[data-adm-close]').onclick=()=>reportDlg.close();
    resolve(result);
   }catch(e){status('16 個重複自新增遷移未完成：'+errorText(e));window.StrengthApp?.notifySyncError?.(e.message);resolve(null);}
  };
 });
}

function personalListener(){
 const uid=user.uid,g=generation,active=()=>g===generation&&user?.uid===uid;
 const receive=confirmedSnapshotMap((changes,full,first)=>{
  if(!active())return;
  const result=patchSnapshotMap(personal,changes,full,d=>({...d.data(),id:d.id}));
  personal=result.next;personalLoaded=true;roleUI();
  if(!legacyMigrationRunning&&(result.changed||first))refresh();
  if(!migrationBlocked&&!legacyMigrationRunning&&!writing&&!lastError&&!pendingShared.size&&!pendingPersonal.size&&!pendingRecords.size)status(isAdmin?'個人動作庫已同步':'個人與分享動作庫已同步');
 });
 const unsub=sdk.onSnapshot(sdk.collection(sdk.db,'users',uid,'personalExercises'),{includeMetadataChanges:true},snap=>{if(active())receive(snap);},e=>{if(active())status('私人動作讀取失敗：'+errorText(e));});
 unsubs.push(unsub);
}
function recordListener(){
 const uid=user.uid,g=generation,active=()=>g===generation&&user?.uid===uid;
 const receive=confirmedSnapshotMap((changes,full,first)=>{
  if(!active())return;
  const result=patchSnapshotMap(records,changes,full,d=>{const v=d.data();return Array.isArray(v.history)?v.history:[];});
  records=result.next;
  const finish=()=>{if(!active())return;recordsLoaded=true;roleUI();if(!legacyMigrationRunning&&(result.changed||first||adminDaily))refresh();if(!migrationBlocked&&!legacyMigrationRunning&&!writing&&!lastError&&!pendingShared.size&&!pendingPersonal.size&&!pendingRecords.size)status(adminDaily?'日常訓練模式：私人紀錄已同步':'私人訓練紀錄已同步');};
  finish();
 });
 const unsub=sdk.onSnapshot(sdk.collection(sdk.db,'users',uid,'records'),{includeMetadataChanges:true},snap=>{if(active())receive(snap);},e=>{if(active())status('私人訓練紀錄讀取失敗：'+errorText(e));});
 unsubs.push(unsub);
}
async function loadCatalogMetadata(g){
 const d=await serverDoc(sdk.doc(sdk.db,'catalog','exercises'));
 if(g===generation)catalogReady=d.exists()&&d.data()?.initialized===true;
}
async function migrateRecords(u,g){
 const uid=u.uid,marker=sdk.doc(sdk.db,'users',uid,'settings','migration');
 if(g!==generation||user?.uid!==uid||confirmedSettings?.recordsMigrated)return;
 const m=await serverDoc(marker);
 if(g!==generation||user?.uid!==uid||m.data()?.done)return;
 const saved=await serverDocs(sdk.collection(sdk.db,'users',uid,'records'));
 if(g!==generation||user?.uid!==uid)return;
 if(!saved.empty){await sdk.setDoc(marker,{done:true,source:'already-present'});return;}
 const old=await serverDocs(sdk.collection(sdk.db,'users',uid,'exercises'));
 if(g!==generation)return;
 const histories=old.docs.map(d=>({id:d.id,history:ownHistory(d.data())})).filter(x=>x.history.length);
 for(let i=0;i<histories.length;i+=200){
  const batch=sdk.writeBatch(sdk.db);
  for(const x of histories.slice(i,i+200))batch.set(sdk.doc(sdk.db,'users',uid,'records',x.id),{history:x.history});
  await batch.commit();if(g!==generation)return;
 }
 await sdk.setDoc(marker,{done:true,source:'legacy-exercises',count:histories.length});
}
async function selectMemberStorage(u,g){
 const uid=u.uid,active=()=>g===generation&&user?.uid===uid;
 const marker=sdk.doc(sdk.db,'users',uid,'settings','private-catalog-v2');
 let known=confirmedSettings;
 if(!known){
  const d=await serverDoc(marker);
  const any=d.exists()?null:await serverDocs(sdk.query(sdk.collection(sdk.db,'users',uid,'settings'),sdk.limit(1)));
  known={privateInitialized:d.data()?.initialized===true,storageMode:d.data()?.mode,markerPresent:d.exists(),settingsEmpty:!!any?.empty};
 }
 if(!active())return false;
 if(known.storageMode===OVERLAY_MODE){
  if(!known.privateInitialized)throw Error('私人差異初始化標記不完整');
  if(typeof window.StrengthApp.normalizeCatalogExercise!=='function')throw Error('請更新 CFitLog 再讀取私人差異');
  const base=await getOverlayBase();
  if(!active())return false;
  overlayBase=withPublishedChanges(base);overlayMode=true;return true;
 }
 if(known.storageMode&&known.storageMode!=='snapshot-v2')throw Error('不支援的私人動作儲存版本');
 if(known.markerPresent||!known.settingsEmpty||uid==='hqpzxoC5sbTOfuDdAfoKuWQGAHJ3')return false;
 let manifest;
 try{manifest=await getOverlayManifest();}catch(e){throw Error('分享動作庫版本暫時無法確認，為避免重複複製，請稍後重試');}
 // Existing accounts never move automatically. Only new accounts created after activation are eligible.
 const created=Date.parse(u.metadata?.creationTime||'');
 if(!manifest.enrollAfter||!Number.isFinite(created)||created<Date.parse(manifest.enrollAfter)||!active())return false;
 if(typeof window.StrengthApp.normalizeCatalogExercise!=='function')throw Error('請更新 CFitLog 再建立私人差異庫');
 const probes=await Promise.all(['personalExercises','overrides','exercises','records'].map(name=>
  serverDocs(sdk.query(sdk.collection(sdk.db,'users',uid,name),sdk.limit(1)))));
 if(!active()||probes.some(d=>!d.empty))return false;
 const base=await getOverlayBase();
 if(!active())return false;
 const migration=sdk.doc(sdk.db,'users',uid,'settings','migration');
 const mode=await sdk.runTransaction(sdk.db,async tx=>{
  if(!active())throw Error('帳號已變更');
  const [m,h]=await Promise.all([tx.get(marker),tx.get(migration)]);
  if(m.exists())return m.data()?.initialized===true&&m.data()?.mode===OVERLAY_MODE;
  if(h.exists())return false;
  tx.set(marker,{initialized:true,mode:OVERLAY_MODE,source:'shared-static-plus-private-differences',createdAt:new Date().toISOString()});
  tx.set(migration,{done:true,source:'new-overlay-member'});
  return true;
 });
 if(!active())return false;
 if(mode){overlayBase=withPublishedChanges(base);overlayMode=true;}
 return mode;
}
async function initializePersonalCatalog(u,g){
 // The migration marker is the switch. The shared catalog is copied ONCE, not merged on every login.
 const uid=u.uid,marker=sdk.doc(sdk.db,'users',uid,'settings','private-catalog-v2');
 if(g!==generation||user?.uid!==uid||confirmedSettings?.privateInitialized)return;
 const marked=await serverDoc(marker);
 if(g!==generation||user?.uid!==uid)return;
 if(marked.data()?.mode===OVERLAY_MODE)throw Error('私人儲存模式已更新，請重新整理');
 if(marked.data()?.initialized)return;
 const [base,ov,existing,legacy]=await Promise.all([
  serverDocs(sdk.collection(sdk.db,'catalog','exercises','items')),
  serverDocs(sdk.collection(sdk.db,'users',uid,'overrides')),
  serverDocs(sdk.collection(sdk.db,'users',uid,'personalExercises')),
  serverDocs(sdk.collection(sdk.db,'users',uid,'exercises'))
 ]);
 if(g!==generation)return;
 // Preserve previously created personal documents; overlay-specific changes take priority.
 const frozen=dbCatalog(new Map(base.docs.map(d=>[d.id,privateDefinition({...d.data(),id:d.id})])));
 for(const d of ov.docs){const v=d.data();if(v.deleted===true)frozen.delete(d.id);else if(v.exercise)frozen.set(d.id,withoutHistory({...v.exercise,id:d.id}));}
 // Recover older personal additions without resurrecting the 82 Excel baseline.
 for(const d of legacy.docs){if(d.id.startsWith('custom-')&&!frozen.has(d.id))frozen.set(d.id,withoutHistory({...d.data(),id:d.id}));}
 for(const d of existing.docs)frozen.set(d.id,withoutHistory({...d.data(),id:d.id}));
 if(!base.docs.length&&!ov.docs.length&&!existing.docs.length&&!legacy.docs.length)
  throw Error('分享動作庫未含資料，已停止首次複製，避免建立空白會員庫');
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
 const snap=await serverDocs(sdk.collection(sdk.db,'users',u.uid,'exercises'));
 if(g!==generation)return;
 recovery=new Map(snap.docs.map(d=>[d.id,withoutHistory({...d.data(),id:d.id})]));
 if(recovery.size){refresh();status(`管理員舊版救援：讀取 ${recovery.size} 個動作。請先匯出備份再發布分享庫。`);}
}
// The daily administrator uses the same static public catalog as overlay users.
function adminReferenceIds(){
 return [...new Set([...records.keys(),...thumbnailOverrides.keys(),...exerciseLists.flatMap(x=>x.exerciseIds||[])])].filter(id=>validThumbnailId(id)&&!shared.has(id)&&!missingAdminIds.has(id));
}
async function loadAdminReferences(ids,g,uid){
 for(let i=0;i<ids.length;i+=20){
  const docs=await Promise.all(ids.slice(i,i+20).map(id=>serverDoc(sdk.doc(sdk.db,'catalog','exercises','items',id))));
  if(g!==generation||user?.uid!==uid||!adminDaily)return;
  for(const d of docs){if(d.exists())shared.set(d.id,withoutHistory({...d.data(),id:d.id}));else missingAdminIds.add(d.id);}
 }
}
function oldPreviewData(){
 if(canManagePublic())return [];
 if(!ownerAccount(authenticatedUser))return [];
 try{return ['member','vip'].flatMap(mode=>{
  const raw=localStorage.getItem('cfitlog-local-v1:preview:'+authenticatedUser.uid+':'+mode);
  if(!raw)return [];
  const data=JSON.parse(raw);
  return ['definitions','records','settings'].some(k=>Object.keys(data[k]||{}).length)?[{mode,data}]:[];
 });}catch{return [];}
}
function exportOldPreviews(){
 const modes=oldPreviewData();if(!modes.length)return;
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify({version:1,kind:'cfitlog-old-local-previews',modes},null,2)],{type:'application/json'}));
 a.download='CFitLog-old-local-previews.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
// Only the public catalog metadata contains published sharing preferences.
let publicCopy=null,copyReady=false,releaseTokens={},publishedChanges=new Map(),releaseSerial=0,lastPublicPhotoSignature='',lastPublicTextSignature='';
function validateCopy(value){
 const {zh,en,url}=value||{};
 if([zh,en,url].some(s=>typeof s!=='string')||!zh.trim()||!en.trim()||zh.length>800||en.length>800||url.length>2048)throw Error('請填寫中英文分享文字與網站連結');
 let parsed;try{parsed=new URL(url);}catch{}
 if(!parsed||parsed.protocol!=='https:'||parsed.username||parsed.password||/\s/.test(url))throw Error('請輸入有效的 HTTPS 網站連結');
 return {zh:zh.trim(),en:en.trim(),url:url.trim()};
}
function withPublishedChanges(base){
 if(!publishedChanges.size)return base;
 const next=new Map(base);
 for(const [id,row] of publishedChanges)if(dbExercise(id,next.get(id)))next.set(id,row);
 return next;
}
function watchPublicSettings(g){/* retired: no catalog/exercises listener */}
async function publicTransaction(work){
 const g=generation;
 const check=()=>{if(g!==generation||!canManagePublic()||!isReady()||modeSwitching)throw Error('請先進入管理員模式並等待公用庫載入');};
 check();
 if(writing||repairingPublic)throw Error('請等待上次儲存完成');
 writing=true;roleUI();
 try{
  const value=await sdk.runTransaction(sdk.db,async tx=>{check();return work(tx,check);});
  check();return value;
 }finally{if(g===generation){writing=false;roleUI();}}
}
async function savePublicCopy(input,expected){
 const value=validateCopy(input);
 if(!copyReady)throw Error('分享設定尚未載入');
 await publicTransaction(async(tx,check)=>{
  const ref=sdk.doc(sdk.db,'catalog','exercises'),doc=await tx.get(ref);
  check();
  if(!doc.data()?.initialized||!structurallySame(doc.data().shareCopy||null,expected))throw Error('分享設定已更新，請重新載入再編輯');
  tx.set(ref,{shareCopy:value},{merge:true});
 });
 publicCopy=value;
}
async function editPublicExercise(before,edited,languageEdit=null){
 const id=String(before.id);
 if(!writesPublic(id)||edited.id!==id||!validThumbnailId(id))throw Error('此動作不在公用庫');
 const row=await publicTransaction(async(tx,check)=>{
  const ref=sdk.doc(sdk.db,'catalog','exercises','items',id),doc=await tx.get(ref);
  check();
  const old={...doc.data(),id};
  if(!doc.exists()||!String(id).startsWith('pub-')||!sameDefinition(before,old))throw Error('公用動作已更新，請重新開啟');
  const next=withoutHistory(old);
  if(!languageEdit?.textOnly)for(const k of ['name','nameEn','equipments','primary','secondary','primaryManual','secondaryManual','description','descriptionEn','primaryMuscles','secondaryMuscles','videoUrl','imageStartUrl','imageEndUrl','thumbnailUrl','imageFrames'])if(edited[k]!==undefined)next[k]=copy(edited[k]);
  if(!next.name?.trim())throw Error('請填寫動作名稱');
  if(languageEdit)next.localizedText=applyLocalizedText(old.localizedText,languageEdit);
  if(new TextEncoder().encode(JSON.stringify(next)).length>850000)throw Error('公用動作資料已達容量上限');
  tx.set(ref,next);
  tx.set(sdk.doc(sdk.db,'catalog','exercises'),{exerciseRevisions:{[id]:crypto.randomUUID()}},{merge:true});
  return next;
 });
 shared.set(id,row);refresh();
}

async function setAccountMode(mode){
 if(!ownerAccount(authenticatedUser)||!['vvip','admin'].includes(mode))throw Error('只有擁有者可以切換管理員模式');
 if(mode===accountMode())return;
 if(modeSwitching||legacyMigrationRunning||repairingPublic||writing||pendingShared.size||pendingPersonal.size||pendingRecords.size)throw Error('尚有未完成的同步，請稍後再切換');
 modeSwitching=true;roleUI();
 try{await loadSession(authenticatedUser,{adminMode:mode==='admin'?'manage':'daily'});}
 finally{modeSwitching=false;roleUI();}
}
async function loadSession(u,{adminMode='daily'}={}){
 window.StrengthApp?.resetAccountScope?.();
 authenticatedUser=u;
 memberVip=false;memberVvip=false;quotaBase=new Map();localReady=false;localData=null;ownerLegacySeparated=false;
 stopListeners();releaseSerial++;releaseTokens={};publishedChanges.clear();publicCopy=null;copyReady=false;overlayMode=false;overlayBase=new Map();memberShared=new Map();legacyPlanState=null;confirmedSettings=null;migrationBlocked=false;missingAdminIds=new Set();thumbnailOverrides.clear();exerciseLists=[];folderOrder=[];routinePlans=[];routineError='';workoutSession=null;workoutSessionError='';thumbnailReady=false;thumbnailError='';user=u;isAdmin=ownerAccount(u);
 adminManage=adminMode==='manage'&&isAdmin;adminDaily=isAdmin&&!adminManage;
 catalogReady=true;publicLoaded=true;personalLoaded=false;recordsLoaded=false;guestCatalogError=false;
 shared=new Map();personal=new Map();records=new Map();recovery=new Map();
 retainedPublicIds.clear();sharedIn=[];sharedOut=[];shareState={accepted:[],declined:[]};sharingLoaded=false;sharingError='';publicUpdateResult=null;publicUpdateError='';publicCatalogTotal=null;publicCatalogCheckedAt=null;
 pendingShared.clear();pendingPersonal.clear();pendingRecords.clear();recordBaselines.clear();writing=false;lastError=null;
 roleUI();refresh();busy(true,'正在載入資料與確認帳號…');
 const g=generation;
 const settingsInitial=u&&!adminManage?thumbnailListener():null;
 try{
  if(!u){await showGuestCatalog(g);return;}
  if(!isAdmin){const tier=await verifiedTier(u);if(g!==generation)return;memberVvip=tier==='vvip';memberVip=tier==='vip';roleUI();}
  if(settingsInitial){const known=await settingsInitial;if(g!==generation)return;if(!known)throw Error('私人設定尚未確認，已停止載入以保護既有資料');}
  // Personal library only: no public-catalog copy/initialization for
  // any account. migrateRecords only folds pre-v2 private records.
  if(adminManage){personalLoaded=true;recordsLoaded=true;thumbnailReady=true;loadPublicCatalog(g);status('管理員模式：僅管理公用庫雲端資料');}
  else{await migrateRecords(u,g);if(g!==generation)return;
  personalListener();recordListener();loadPublicCatalog(g);
  if(!isAdmin)memberSharedListener();
  void loadSharing(g);
  status(isAdmin?'個人動作庫正在載入…':'個人與分享動作庫正在載入…');}
  roleUI();refresh(true);
 }catch(e){if(g===generation)status('雲端載入失敗：'+errorText(e)+'。既有資料不會被清除。');}
 finally{if(g===generation)busy(false);}
}
// The stored shape stays /records/{exerciseId}: {history:[...]}. A transaction
// applies only the changed record IDs to the latest server array. The old
// whole-array batch could overwrite another phone's newly saved records.
function historyIndex(history){
 const map=new Map();
 for(const row of history){
  if(!row||row.id===undefined||row.id===null||String(row.id)===''||map.has(String(row.id)))return null;
  map.set(String(row.id),row);
 }
 return map;
}
function mergeRecordHistory(before,desired,latest){
 before=before||[];desired=desired||[];latest=latest||[];
 if(structurallySame(latest,desired))return copy(latest);
 if(structurallySame(latest,before))return copy(desired);
 const b=historyIndex(before),d=historyIndex(desired),l=historyIndex(latest);
 const conflict=()=>{throw Error('同一筆訓練紀錄已在其他裝置變更；本機修改尚未同步，請先匯出 JSON 備份再確認。');};
 if(!b||!d||!l)return conflict();
 // Raw reordering without stable sequence information cannot be merged safely.
 const commonBefore=[...b.keys()].filter(id=>d.has(id)),commonAfter=[...d.keys()].filter(id=>b.has(id));
 if(!same(commonBefore,commonAfter))return conflict();
 for(const id of new Set([...b.keys(),...d.keys()])){
  const old=b.get(id),next=d.get(id),remote=l.get(id);
  if(structurallySame(old,next))continue;
  if(!structurallySame(remote,old)&&!structurallySame(remote,next))return conflict();
  if(next===undefined)l.delete(id);else l.set(id,copy(next));
 }
 return [...l.values()];
}
function collectChanges(hint){
 if(canManagePublic())return;
 if(!isReady())return;
 const live=new Map(window.StrengthApp.getExercises().map(e=>[key(e),e]));
 // Common record-only actions supply their affected IDs, avoiding normalization
 // and comparison of the ~1000 exercise definitions on each workout save.
 const recordOnly=Array.isArray(hint?.recordIds)&&hint.recordIds.every(id=>typeof id==='string'&&live.has(id));
 if(!recordOnly){
  const source=currentCatalog();
  const queue=(id,next)=>{
   if(ownerWorkspace()){
    if(writesPublic(id))pendingShared.set(id,next);
    else pendingPersonal.set(id,overlayMutation(currentPrivateBase(),id,next));
   }else if(memberShared.has(id)){
    // Editing a shared definition stores her own override; deleting it
    // stores a hidden marker. Restoring the shared version clears both.
    // Her records are never touched by any of these.
    pendingPersonal.set(id,next===null?{id,_cfitHidden:true}:sameDefinition(memberShared.get(id),next)?null:next);
   }else pendingPersonal.set(id,overlayMode?overlayMutation(overlayBase,id,next):next);
  };
  for(const [id,e] of live){if(e?._cfitMissingDefinition)continue;const next=privateDefinition(e),original=source.get(id);
   if(original?.localizedText&&!next.localizedText)next.localizedText=copy(original.localizedText);
   if(original?._cfitPersonalCopy===true&&next._cfitPersonalCopy!==true){next._cfitPersonalCopy=true;next._cfitSourceId=original._cfitSourceId||id;if(original.localizedText&&!next.localizedText)next.localizedText=copy(original.localizedText);}
   const displayed=original?privateDefinition(isAdmin?displayedDefinition(id,original):original):original;
   if(overlayMode||isAdmin?!sameDefinition(next,displayed):!same(next,displayed))queue(id,next);
  }
  for(const id of source.keys())if(!live.has(id)&&!source.get(id)?._cfitMissingDefinition)queue(id,null);
 }
 const ids=recordOnly?new Set(hint.recordIds):live.keys();
 for(const id of ids){
  const log=ownHistory(live.get(id)),old=effectiveRecord(id);
  if(!structurallySame(log,old)){
   if(!pendingRecords.has(id))recordBaselines.set(id,old);
   pendingRecords.set(id,log.length?log:null);
  }
 }
 // Deleted actions' historical logs remain untouched in the private records collection.
}
function onLocalSave(hint){
 if(canManagePublic())return false;
 if(!user){try{return saveLocal();}catch(e){status(e.message);window.StrengthApp?.notifySyncError?.(e.message);refresh(true);return false;}}
 if(!isReady()){status('私人資料尚未載入或遷移中，沒有儲存！');refresh(true);return false;}
 if(repairingPublic){status('公用庫正進行比對，請稍後儲存');refresh(true);return false;}
 if(!isAdmin&&!Array.isArray(hint?.recordIds)){
  const live=new Map(window.StrengthApp.getExercises().map(e=>[key(e),e]));
  const prior=currentCatalog(),hasNew=[...live.keys()].some(id=>!prior.has(id));
  if(hasNew&&!quotaAllows(live,prior)){const message='自建動作已達 '+exerciseLimit()+' 個上限';status(message);window.StrengthApp?.notifySyncError?.(message);refresh(true);return false;}
 }
 collectChanges(hint);
 if(!pendingShared.size&&!pendingPersonal.size&&!pendingRecords.size)return true;
 status('已排入同步，等待 Firestore 確認…');
 clearTimeout(timer);timer=setTimeout(flush,180);return true;
}
async function flush(){
 if(!user)return localReady;
 clearTimeout(timer);if(writing||!sdk||!isReady())return false;
 if(!pendingShared.size&&!pendingPersonal.size&&!pendingRecords.size)return true;
 writing=true;lastError=null;const g=generation,uid=user.uid;
 const cat=new Map(pendingShared),priv=new Map(pendingPersonal),log=new Map(pendingRecords);
 const baselines=new Map(recordBaselines);
 const active=()=>g===generation&&user?.uid===uid;
 status('正在寫入 Firestore…');
 try{
  if(cat.size&&!canManagePublic())throw Error('請先進入管理員模式再修改公用庫');
  const defs=[...[...cat].map(([id,val])=>({type:'shared',id,val})),...[...priv].map(([id,val])=>({type:'personal',id,val}))];
  for(let i=0;i<defs.length;i+=150){
   if(!active())return false;
   const chunk=defs.slice(i,i+150),batch=sdk.writeBatch(sdk.db);
   for(const op of chunk){
    const ref=op.type==='shared'?sdk.doc(sdk.db,'catalog','exercises','items',op.id):sdk.doc(sdk.db,'users',uid,'personalExercises',op.id);
    if(op.val===null)batch.delete(ref);else batch.set(ref,op.val);
   }
   await batch.commit();if(!active())return false;
   for(const {type,id,val} of chunk){
    const base=type==='shared'?shared:personal,pending=type==='shared'?pendingShared:pendingPersonal;
    if(val===null)base.delete(id);else base.set(id,val);
    if(same(pending.get(id),val))pending.delete(id);
   }
  }
  const entries=[...log];
  for(let i=0;i<entries.length;i+=30){
   if(!active())return false;
   const chunk=entries.slice(i,i+30),refs=chunk.map(([id])=>sdk.doc(sdk.db,'users',uid,'records',id));
   const observed=chunk.map(([id])=>records.get(id));
   const committed=await sdk.runTransaction(sdk.db,async tx=>{
    if(!active())throw Error('帳號已變更');
    perf.recordTransactionAttempts++;
    const snapshots=await Promise.all(refs.map(ref=>tx.get(ref)));
    if(!active())throw Error('帳號已變更');
    const histories=chunk.map(([id,desired],j)=>{
     const snap=snapshots[j],data=snap.data(),latest=Array.isArray(data?.history)?data.history:[];
     // Missing/malformed legacy data is never silently overwritten.
     if(snap.exists()&&data?.history!==undefined&&!Array.isArray(data.history))throw Error('訓練紀錄格式異常，已停止同步以保護資料');
     const history=mergeRecordHistory(baselines.get(id)||[],desired||[],latest);
     if(!structurallySame(history,latest)){
      if(history.length)tx.set(refs[j],{history},{merge:true});else tx.delete(refs[j]);
     }
     return history;
    });
    return histories;
   });
   if(!active())return false;
   for(let j=0;j<chunk.length;j++){
    const [id,sent]=chunk[j],history=committed[j];
    // Keep a newer authoritative listener snapshot if it arrived during the transaction.
    if(records.get(id)===observed[j]){if(history.length)records.set(id,history);else records.delete(id);}
    if(same(pendingRecords.get(id),sent)){
     pendingRecords.delete(id);recordBaselines.delete(id);
    }else{
     // Edits entered while this transaction was running stay queued. Its
     // acknowledged intended state becomes their baseline, not the remote additions.
     recordBaselines.set(id,copy(sent||[]));
    }
   }
  }
  refresh();if(typeof scheduleShareSync==='function')scheduleShareSync();status(canManagePublic()?'Firestore 已確認：公用動作與私人資料已儲存':'Firestore 已確認：私人動作與紀錄已儲存');
  return !(pendingShared.size||pendingPersonal.size||pendingRecords.size);
 }catch(e){
  if(active()){
   lastError=e;refresh();status('雲端儲存失敗（尚未確認）︰'+errorText(e)+'。請匯出 JSON 備份並勿登出。');
   window.StrengthApp?.notifySyncError?.('雲端同步未完成，請開啟帳號選單查看，勿登出');
  }
  return false;
 }finally{
  if(active()){
   writing=false;
   if(!lastError&&(pendingShared.size||pendingPersonal.size||pendingRecords.size)){clearTimeout(timer);timer=setTimeout(flush,250);}
  }
 }
}

// Explicit public snapshot operations. These write ONLY personalExercises and never records.
async function publicCatalogSnapshot(){
 if(overlayMode)return dbCatalog(overlayBase);
 const snap=await serverDocs(sdk.collection(sdk.db,'catalog','exercises','items'));
 if(snap.empty)throw Error('公用動作庫目前沒有資料，為避免清空個人動作，已取消操作');
 return dbCatalog(new Map(snap.docs.map(d=>[d.id,withoutHistory({...d.data(),id:d.id})])));
}
function memberOperationsAllowed(){
 if(!user||canManagePublic()||!isReady())throw Error('請切換個人訓練模式並等待私人資料同步完成');
}
async function writePersonalMutations(changes){
 memberOperationsAllowed();
 const uid=user.uid,g=generation;
 if(writing||pendingPersonal.size||pendingRecords.size||pendingShared.size){
  while(writing)await new Promise(r=>setTimeout(r,80));
  if(!await flush())throw Error('前一筆修改尚未同步，請先處理雲端同步狀態');
 }
 if(g!==generation||user?.uid!==uid)throw Error('帳號已變更');
 // Keep local catalogs unchanged until confirmed server-side commit.
 const operations=[...changes].map(([id,val])=>[id,overlayMode||ownerWorkspace()?overlayMutation(currentPrivateBase(),id,val):val]);
 for(let i=0;i<operations.length;i+=150){
  const batch=sdk.writeBatch(sdk.db);
  for(const [id,val] of operations.slice(i,i+150)){
   const ref=sdk.doc(sdk.db,'users',uid,'personalExercises',id);
   if(val===null)batch.delete(ref);else batch.set(ref,privateDefinition(val));
  }
  await batch.commit();
  if(g!==generation||user?.uid!==uid)throw Error('帳號已變更，請重新登入確認結果');
 }
 for(const [id,val] of operations){if(val===null)personal.delete(id);else personal.set(id,privateDefinition(val));}
 refresh();if(typeof scheduleShareSync==='function')scheduleShareSync();
 status(`Firestore 已確認更新 ${operations.length} 個私人動作，訓練紀錄未修改`);
 return {ok:true,updated:operations.length};
}
async function syncExerciseFromPublic(id,hint={}){
 throw publicRetiredError();
 try{
  memberOperationsAllowed();
  const targetId=String(id);
  if(ownerWorkspace()&&!ownerPublicBase().has(targetId)||!ownerWorkspace()&&quotaBase?.has(targetId)&&!dbExercise(targetId,quotaBase.get(targetId)))throw Error('此動作不屬於公用 DB 動作庫');
  // Match exact document ID first; old imported copies can have a different ID.
  let candidate=null;
  const g=generation;
  if(overlayMode)candidate=dbCatalog(overlayBase).get(targetId)||null;
  else {const snapshot=await serverDoc(sdk.doc(sdk.db,'catalog','exercises','items',targetId));
   if(snapshot.exists()&&dbExercise(targetId,snapshot.data()))candidate={...snapshot.data(),id:targetId};}
  if(g!==generation)throw Error('帳號已變更');
  if(!candidate){
   const all=await publicCatalogSnapshot();
   if(g!==generation)throw Error('帳號已變更');
   const current=effectivePersonalCatalog();
   const norm=v=>String(v||'').trim().replace(/\s+/g,'').toLocaleLowerCase();
   const name=norm(hint.name||current.get(targetId)?.name);
   const large=norm(hint.large||current.get(targetId)?.large);
   const detail=norm(hint.detail||current.get(targetId)?.detail);
   let matches=[...all.values()].filter(e=>norm(e.name)===name&&norm(e.large)===large&&norm(e.detail)===detail);
   if(!matches.length)matches=[...all.values()].filter(e=>norm(e.name)===name);
   if(matches.length!==1)throw Error(matches.length?'公用動作庫有多個同名動作，無法自動判斷要同步哪一個':'公用動作庫找不到對應動作，可能已被管理員刪除或更名');
   candidate=matches[0];
  }
  // Keep the member's own ID so private records remain associated with this exercise.
  // The public document is copied as DATA ONLY; records live in /records, untouched.
  if(!isAdmin&&dbExercise(candidate.id,candidate))publishedChanges.set(candidate.id,withoutHistory(candidate));
  const updated={...privateDefinition(candidate),id:targetId};
  const result=await writePersonalMutations([[targetId,updated]]);
  status('Firestore 已確認同步公用動作：'+(updated.name||targetId)+'；訓練紀錄未修改');
  return result;
 }catch(e){const message=errorText(e);status('同步單一動作失敗：'+message);return {ok:false,error:message};}
}
async function inspectPublicRestore(){
 throw publicRetiredError();
 try{memberOperationsAllowed();const g=generation,pub=await publicCatalogSnapshot();if(g!==generation)throw Error('帳號已變更');const current=effectivePersonalCatalog();const custom=[...current.keys()].filter(id=>!pub.has(id));return {ok:true,publicCount:pub.size,personalCount:current.size,customCount:custom.length};}
 catch(e){return {ok:false,error:errorText(e)}}
}
async function restorePersonalFromPublic({removeCustom=false}={}){
 throw publicRetiredError();
 try{memberOperationsAllowed();
  const g=generation,pub=await publicCatalogSnapshot();
  if(g!==generation)throw Error('帳號已變更');
  const current=effectivePersonalCatalog(),changes=new Map();
  for(const [id,e] of pub){if(overlayMode?!sameDefinition(current.get(id),e):!same(current.get(id),e))changes.set(id,e);}
  if(removeCustom)for(const id of current.keys())if(!pub.has(id))changes.set(id,null);
  if(!changes.size){status('私人動作已與公用動作一致，無須更新；紀錄不變');return {ok:true,updated:0};}
  return await writePersonalMutations(changes);
 }catch(e){const message=errorText(e);status('還原私人動作失敗：'+message);return {ok:false,error:message};}
}


function catalogDifference(github,cloud){
 return {github:github.size,cloud:cloud.size,missing:[...github].filter(([id])=>!cloud.has(id)).map(([id,e])=>({id,name:e.name})),cloudOnly:[...cloud].filter(([id])=>!github.has(id)).map(([id,e])=>({id,name:e.name})),definitionDifferences:[...github].filter(([id,e])=>cloud.has(id)&&!sameDefinition(e,cloud.get(id))).map(([id,e])=>({id,name:e.name}))};
}
async function separateOwnerCatalog(){
 throw publicRetiredError();
 if(!ownerWorkspace()||canManagePublic()||!isReady()||repairingPublic||writing||pendingShared.size||pendingPersonal.size||pendingRecords.size)throw Error('請切回個人模式並等待同步完成');
 const g=generation,uid=user.uid,active=()=>g===generation&&user?.uid===uid&&ownerWorkspace()&&!canManagePublic();
 repairingPublic=true;writing=true;roleUI();
 try{
  const raw=await serverDocs(sdk.collection(sdk.db,'catalog','exercises','items'));
  const legacy=legacyCatalog(new Map(raw.docs.map(d=>[d.id,withoutHistory({...d.data(),id:d.id})])));
  if(!active()||!legacy.size||legacy.size>200)throw Error('舊動作庫資料異常，已停止');
  const marker=sdk.doc(sdk.db,'users',uid,'settings',separationMarker);
  if(!confirm('將 '+legacy.size+' 個非 DB 動作歸入你的私人動作庫？\n保留既有私人版本、原動作 ID、圖片、紀錄及清單。舊分享資料先保留作為 MCP 相容備份。'))return null;
  const ids=[...legacy.keys()],refs=ids.map(id=>sdk.doc(sdk.db,'users',uid,'personalExercises',id));
  const result=await sdk.runTransaction(sdk.db,async tx=>{
   const publicRefs=ids.map(id=>sdk.doc(sdk.db,'catalog','exercises','items',id));
   const [done,...all]=await Promise.all([tx.get(marker),...refs.map(ref=>tx.get(ref)),...publicRefs.map(ref=>tx.get(ref))]);
   const docs=all.slice(0,ids.length),current=all.slice(ids.length);
   if(!active())throw Error('帳號已變更');
   if(done.data()?.done===true)return {added:0,rows:[]};
   if(current.some((d,i)=>!d.exists()||!structurallySame(withoutHistory({...d.data(),id:ids[i]}),legacy.get(ids[i]))))throw Error('舊分享動作已變更，請重新核對');
   const rows=[];let n=0;
   for(let i=0;i<ids.length;i++){
    const id=ids[i],existing=docs[i];
    // Existing private override or hidden marker is authoritative.
    if(existing.exists()){rows.push([id,{...existing.data(),id}]);continue;}
    const value=legacy.get(id);tx.set(refs[i],value);rows.push([id,value]);n++;
   }
   tx.set(marker,{done:true,source:'legacy-non-db-private-copy',count:ids.length,createdAt:new Date().toISOString()});
   return {added:n,rows};
  });
  if(!active())throw Error('帳號已變更');
  const check=await serverDocs(sdk.collection(sdk.db,'users',uid,'personalExercises'));
  const saved=new Map(check.docs.map(d=>[d.id,{...d.data(),id:d.id}]));
  if(!active()||ids.some(id=>!saved.has(id)))throw Error('私人動作複查未完成，舊資料仍保留');
  personal=saved;ownerLegacySeparated=true;refresh(true);roleUI();
  status('分類完成：DB 公用 '+dbCatalog(new Map(raw.docs.map(d=>[d.id,d.data()]))).size+'｜私人舊動作 '+ids.length+'｜新增私人定義 '+result.added+'（原資料保留作 MCP 相容）');
  return {added:result.added,total:ids.length};
 }finally{repairingPublic=false;writing=false;roleUI();}
}

async function repairPublicCatalog(){
 throw publicRetiredError();
 if(!canManagePublic()||!isReady()||repairingPublic||writing||pendingShared.size||pendingPersonal.size||pendingRecords.size)throw Error('請進入管理公用動作庫並等待同步完成');
 const g=generation,uid=user.uid,active=()=>g===generation&&user?.uid===uid&&canManagePublic();
 repairingPublic=true;writing=true;roleUI();let added=0;
 try{
  const github=dbCatalog(await getOverlayBase()),published=dbCatalog(await getPublishedCatalog());
  if(!active()||github.size!==published.size||[...github].some(([id,e])=>!structurallySame(e,published.get(id))))throw Error('GitHub 公用版本不一致，已停止');
  const cloud=await publicCatalogSnapshot(),before=catalogDifference(github,cloud);
  if(!active())throw Error('帳號已變更');
  if(before.missing.length&& !confirm('GitHub '+before.github+' 筆，Firebase '+before.cloud+' 筆。\n只補缺少的 '+before.missing.length+' 筆：\n'+before.missing.map(x=>x.name+' ('+x.id+')').join('\n')+'\n不覆寫、不刪除任何既有動作、私人資料或圖片。確定補齊？'))return null;
  for(let i=0;i<before.missing.length;i+=35){
   if(!active())throw Error('帳號已變更');
   const part=before.missing.slice(i,i+35),refs=part.map(x=>sdk.doc(sdk.db,'catalog','exercises','items',x.id));
   added+=await sdk.runTransaction(sdk.db,async tx=>{
    const snaps=await Promise.all(refs.map(ref=>tx.get(ref)));
    if(!active())throw Error('帳號已變更');
    let n=0;for(let j=0;j<part.length;j++)if(!snaps[j].exists()){const row=github.get(part[j].id);tx.set(refs[j],withoutHistory(row));n++;}
    return n;
   });
  }
  const final=await publicCatalogSnapshot(),after=catalogDifference(github,final);
  if(!active())throw Error('帳號已變更');
  if(after.missing.length)throw Error('仍有 '+after.missing.length+' 筆缺少，請重新核對');
  status('比對完成：GitHub '+after.github+'｜Firebase '+after.cloud+'｜補齊 '+added+'｜缺少 0｜雲端獨有 '+after.cloudOnly.length+'｜定義差異 '+after.definitionDifferences.length+'（保留原值）');
  return {before,after,added};
 }finally{repairingPublic=false;writing=false;roleUI();}
}
// One-time, versioned muscle-audit migration (2026-12-24): static GitHub
// catalog is the source of truth for muscle fields only. Other cloud fields
// (images, video, description, history, ...) are preserved; no documents are
// added or deleted. Idempotent and safe to retry after a partial failure.
const MUSCLE_AUDIT_VERSION='2026-12-24-muscle-audit-v1';
function muscleAuditPatch(staticRow,cloudRow){
 if(!staticRow||!cloudRow)return null;
 const fields=['primaryMuscles','secondaryMuscles','primary','secondary','detail'];
 if(Object.hasOwn(staticRow,'primaryManual'))fields.push('primaryManual');
 if(Object.hasOwn(staticRow,'secondaryManual'))fields.push('secondaryManual');
 if(!String(staticRow.id).startsWith('fedb-'))fields.push('large');
 const patch={};
 for(const k of fields)if(!structurallySame(staticRow[k],cloudRow[k]))patch[k]=copy(staticRow[k]);
 // Legacy renames formerly applied as display overrides; write them back once.
 if(staticRow.id==='excel-22'&&cloudRow.name==='哈克深蹲')patch.name=staticRow.name;
 if(staticRow.id==='custom-mx2p1qq6-7gxyb4'&&cloudRow.name==='坐姿獨立划船機'){
  patch.name=staticRow.name;
  if(typeof cloudRow.description==='string'&&cloudRow.description.startsWith('Iso-Lateral Seated Row'))
   patch.description=cloudRow.description.replace(/^Iso-Lateral Seated Row(?=\n|$)/,'Chest-Supported Seated Machine Row (Neutral Grip)');
 }
 return Object.keys(patch).length?patch:null;
}
async function migratePublicMuscleAudit(){
 throw publicRetiredError();
 if(!canManagePublic()||!isReady()||repairingPublic||writing||pendingShared.size||pendingPersonal.size||pendingRecords.size)throw Error('請進入管理公用動作庫並等待同步完成');
 const g=generation,uid=user.uid,active=()=>g===generation&&user?.uid===uid&&canManagePublic();
 repairingPublic=true;writing=true;roleUI();
 try{
  const staticRows=await getOverlayBase(),published=await getPublishedCatalog();
  if(!active()||staticRows.size!==published.size||[...staticRows].some(([id,e])=>!structurallySame(e,published.get(id))))throw Error('GitHub 公用版本不一致，已停止');
  const metaRef=sdk.doc(sdk.db,'catalog','exercises'),meta=await serverDoc(metaRef);
  if(!active())throw Error('帳號已變更');
  if(!meta.exists()||meta.data()?.initialized!==true)throw Error('公用動作庫尚未初始化');
  const already=meta.data()?.muscleAuditVersion===MUSCLE_AUDIT_VERSION;
  const readCloud=async()=>{
   const snap=await serverDocs(sdk.collection(sdk.db,'catalog','exercises','items'));
   return new Map(snap.docs.map(d=>[d.id,{...d.data(),id:d.id}]));
  };
  const cloud=await readCloud();
  if(!active())throw Error('帳號已變更');
  const missing=[...staticRows.keys()].filter(id=>!cloud.has(id));
  const cloudOnly=[...cloud.keys()].filter(id=>!staticRows.has(id));
  const planned=[...staticRows].filter(([id,row])=>cloud.has(id)&&muscleAuditPatch(row,cloud.get(id))).map(([id])=>id);
  if(!planned.length){
   if(!already)await sdk.runTransaction(sdk.db,async tx=>{
    const doc=await tx.get(metaRef);if(!active())throw Error('帳號已變更');
    if(doc.data()?.muscleAuditVersion!==MUSCLE_AUDIT_VERSION)
     tx.set(metaRef,{muscleAuditVersion:MUSCLE_AUDIT_VERSION,muscleAuditUpdatedAt:new Date().toISOString()},{merge:true});
   });
   status('肌肉部位修正已是最新：雲端 '+cloud.size+' 筆無差異'+(missing.length?'｜缺少 '+missing.length+' 筆（未自動補）':'')+(cloudOnly.length?'｜雲端獨有 '+cloudOnly.length+' 筆（保留）':''));
   return {updated:0,missing:missing.length,cloudOnly:cloudOnly.length,already:true};
  }
  if(!confirm('將靜態 catalog 的肌肉部位修正套用到 Firestore 公用庫？\n待更新 '+planned.length+' 筆（僅 primaryMuscles／secondaryMuscles／primary／secondary／detail 等肌肉欄位），保留圖片、影片、說明與其他欄位；不新增、不刪除文件。'+(missing.length?'\n雲端缺少 '+missing.length+' 筆，不會自動補齊。':'')+(cloudOnly.length?'\n雲端獨有 '+cloudOnly.length+' 筆，保留不動。':'')+(already?'\n此版本先前已套用過，重新套用會覆寫雲端肌肉欄位的手動修改。':'')+'\n確定執行？'))return null;
  const updatedIds=[];
  for(let i=0;i<planned.length;i+=35){
   if(!active())throw Error('帳號已變更，已更新 '+updatedIds.length+' 筆，可重新執行續完');
   const part=planned.slice(i,i+35),refs=part.map(id=>sdk.doc(sdk.db,'catalog','exercises','items',id));
   const done=await sdk.runTransaction(sdk.db,async tx=>{
    const snaps=await Promise.all(refs.map(ref=>tx.get(ref)));
    if(!active())throw Error('帳號已變更');
    const ids=[];
    snaps.forEach((snap,j)=>{
     if(!snap.exists())return;
     const patch=muscleAuditPatch(staticRows.get(part[j]),{...snap.data(),id:part[j]});
     if(patch){tx.set(refs[j],{...snap.data(),...patch});ids.push(part[j]);}
    });
    return ids;
   });
   updatedIds.push(...done);
   status('肌肉部位修正套用中：'+updatedIds.length+'／'+planned.length+' 筆');
  }
  if(!active())throw Error('帳號已變更，已更新 '+updatedIds.length+' 筆，可重新執行確認');
  const finalCloud=await readCloud();
  if(!active())throw Error('帳號已變更');
  const remaining=[...staticRows].filter(([id,row])=>finalCloud.has(id)&&muscleAuditPatch(row,finalCloud.get(id))).length;
  if(remaining)throw Error('仍有 '+remaining+' 筆差異，請重新執行');
  const fedbUpdated=updatedIds.filter(id=>id.startsWith('fedb-'));
  await sdk.runTransaction(sdk.db,async tx=>{
   const doc=await tx.get(metaRef);if(!active())throw Error('帳號已變更');
   const revisions={...(doc.data()?.exerciseRevisions||{})};
   for(const id of fedbUpdated)revisions[id]=crypto.randomUUID();
   tx.set(metaRef,{muscleAuditVersion:MUSCLE_AUDIT_VERSION,muscleAuditUpdatedAt:new Date().toISOString(),exerciseRevisions:revisions},{merge:true});
  });
  status('肌肉部位修正完成：更新 '+updatedIds.length+' 筆｜缺少 '+missing.length+' 筆（未補）｜雲端獨有 '+cloudOnly.length+' 筆（保留）');
  return {updated:updatedIds.length,missing:missing.length,cloudOnly:cloudOnly.length,already:false};
 }finally{repairingPublic=false;writing=false;roleUI();}
}
async function importBaseCatalog(rows,progress=()=>{}){
 throw publicRetiredError();
 if(!canManagePublic()||!isReady())throw Error('請進入管理員模式並等待雲端同步');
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


/* Phase 3B: owner-authorized, previewed snapshot migration. No record,
 * gallery, list, legacy or public document is written by these functions.
 * Backup is downloaded and re-selected locally; it never leaves this user session.
 */
const backupSchema='cfitlog-snapshot-backup-v1';
const migrationMarkerPath='private-catalog-v2';
function jsonDefinition(value){
 if(value===null||typeof value==='string'||typeof value==='boolean'||(typeof value==='number'&&Number.isFinite(value)))return true;
 if(Array.isArray(value))return value.every(jsonDefinition);
 if(value&&Object.getPrototypeOf(value)===Object.prototype)return Object.values(value).every(jsonDefinition);
 return false;
}
function migrationPlan(base,documents){
 if(!Array.isArray(documents)||!documents.length)throw Error('舊動作庫為空或格式不明；已停止遷移');
 const raw=new Map();
 for(const entry of documents){
  const id=entry?.id,data=entry?.data;
  if(!validThumbnailId(id)||raw.has(id)||!data||!jsonDefinition(data)||typeof data.name!=='string'||!data.name.trim()
    ||Object.hasOwn(data,'history')||Object.hasOwn(data,'rpe')||Object.hasOwn(data,'_cfitHidden')||(Object.hasOwn(data,'id')&&data.id!==id))
    throw Error('舊動作資料格式不符，已停止遷移：'+String(id||''));
  raw.set(id,data);
 }
 const original=new Map([...raw].map(([id,data])=>[id,{...data,id}]));
 // Only exact definitions are redundant. Even an unknown field must be retained.
 const identical=[...original].filter(([id,row])=>base.has(id)&&structurallySame(base.get(id),row)).map(([id])=>id);
 const custom=[...original.keys()].filter(id=>!base.has(id));
 const hidden=[...base.keys()].filter(id=>!original.has(id));
 if(hidden.length>350)throw Error('隱藏動作過多，需分批專案遷移；未寫入任何資料');
 const sparse=new Map(original);
 for(const id of identical)sparse.delete(id);
 for(const id of hidden)sparse.set(id,{id,_cfitHidden:true});
 if(!sameCatalog(original,overlayCatalog(base,sparse)))throw Error('模擬遷移核對失敗');
 return {raw,original,identical,custom,hidden,retained:original.size-identical.length,sparseSize:sparse.size};
}
function sameCatalog(a,b){
 return a.size===b.size&&[...a].every(([id,row])=>b.has(id)&&structurallySame(row,b.get(id)));
}
function migrationSummary(p,base){return {publicCount:base.size,oldCount:p.original.size,identical:p.identical.length,custom:p.custom.length,modified:p.retained-p.custom.length,hidden:p.hidden.length,remaining:p.sparseSize};}
function migrationRefs(uid){
 return {marker:sdk.doc(sdk.db,'users',uid,'settings',migrationMarkerPath),
  recordsMarker:sdk.doc(sdk.db,'users',uid,'settings','migration'),
  collection:sdk.collection(sdk.db,'users',uid,'personalExercises'),
  doc:id=>sdk.doc(sdk.db,'users',uid,'personalExercises',id)};
}
function migrationContext(){
 if(!user||isAdmin||!isReady()||legacyMigrationRunning)throw Error('請以一般會員登入，並等待私人資料同步完成');
 if(writing||pendingShared.size||pendingPersonal.size||pendingRecords.size)throw Error('尚有未完成的同步，請稍後再試');
 const uid=user.uid,g=generation;
 const active=()=>{if(g!==generation||user?.uid!==uid)throw Error('帳號已變更，已停止遷移');};
 return {uid,g,active,...migrationRefs(uid)};
}
function snapshotDocuments(snap){return snap.docs.map(d=>({id:d.id,data:d.data()}));}
function rawCatalog(snap){return new Map(snapshotDocuments(snap).map(x=>[x.id,x.data]));}
function backupMarkerAllowed(m){return m?.initialized===true&&(!m.mode||m.mode==='snapshot-v2')&&jsonDefinition(m);}
function switchedMarker(backup){return {...backup.marker,mode:OVERLAY_MODE,source:'legacy-snapshot-phase3b',phase3b:{backupAt:backup.createdAt,baseFiles:backup.baseFiles}};}
function validateMigrationBackup(backup,ctx,manifest,base){
 if(backup?.schema!==backupSchema||backup.uid!==ctx.uid||!backupMarkerAllowed(backup.marker)||typeof backup.createdAt!=='string'||!Number.isFinite(Date.parse(backup.createdAt))
   ||!structurallySame(backup.baseFiles,manifest.files))throw Error('備份帳號、版本或分享庫版本不符；未修改資料');
 return migrationPlan(base,backup.documents);
}
async function previewLegacyMigration(){
 throw publicRetiredError();
 const ctx=migrationContext();
 if(overlayMode)throw Error('此帳號已採用分享動作庫');
 const [manifest,base,old,mark,rec]=await Promise.all([getOverlayManifest(),getOverlayBase(),serverDocs(ctx.collection),serverDoc(ctx.marker),serverDoc(ctx.recordsMarker)]);
 ctx.active();
 if(!backupMarkerAllowed(mark.data())||rec.data()?.done!==true)throw Error('舊版初始化或訓練紀錄遷移尚未完成');
 const documents=snapshotDocuments(old),p=migrationPlan(base,documents);
 return {summary:migrationSummary(p,base),backup:{schema:backupSchema,uid:ctx.uid,createdAt:new Date().toISOString(),baseFiles:manifest.files,marker:mark.data(),documents}};
}
function exactHidden(id){return {id,_cfitHidden:true};}
async function readTxDocs(tx,ctx,ids){
 const rows=new Map();
 for(let i=0;i<ids.length;i+=40){
  const snaps=await Promise.all(ids.slice(i,i+40).map(id=>tx.get(ctx.doc(id))));
  for(const d of snaps)if(d.exists())rows.set(d.id,d.data());
 }
 return rows;
}
async function applyLegacyMigration(backup){
 throw publicRetiredError();
 const ctx=migrationContext();
 if(overlayMode)throw Error('此帳號已採用分享動作庫，若清理未完成請使用同一備份重新核對');
 legacyMigrationRunning=true;busy(true,'正在核對並遷移私人動作庫…');
 let switched=false,removed=0;
 try{
  const [manifest,base]=await Promise.all([getOverlayManifest(),getOverlayBase()]);
  const p=validateMigrationBackup(backup,ctx,manifest,base),nextMarker=switchedMarker(backup);
  const [old,mark,rec]=await Promise.all([serverDocs(ctx.collection),serverDoc(ctx.marker),serverDoc(ctx.recordsMarker)]);
  ctx.active();
  if(!structurallySame(mark.data(),backup.marker)||rec.data()?.done!==true||!sameCatalog(rawCatalog(old),p.raw))throw Error('備份後資料已有變更，請重新預覽及備份');
  // Switch atomically with hidden markers. No duplicates are deleted in this transaction.
  await sdk.runTransaction(sdk.db,async tx=>{
   ctx.active();const m=await tx.get(ctx.marker),r=await tx.get(ctx.recordsMarker);
   if(!structurallySame(m.data(),backup.marker)||r.data()?.done!==true)throw Error('遷移狀態已變更');
   const all=await readTxDocs(tx,ctx,[...p.raw.keys(),...p.hidden]);
   ctx.active();if(!sameCatalog(all,p.raw))throw Error('其他裝置已修改動作，已取消遷移');
   for(const id of p.hidden)tx.set(ctx.doc(id),exactHidden(id));
   tx.set(ctx.marker,nextMarker);
  });
  switched=true;ctx.active();
  // Confirm the full catalog before removing anything.
  const after=rawCatalog(await serverDocs(ctx.collection));ctx.active();
  const expanded=new Map([...after].map(([id,data])=>[id,{...data,id}]));
  if(!sameCatalog(overlayCatalog(base,expanded),p.original))throw Error('遷移後動作核對不一致，未刪除任何舊定義，請保留備份並聯絡管理者');
  // A duplicate may be removed only if the marker and this exact document
  // remain unchanged. An interrupted cleanup leaves a valid overlay.
  for(let i=0;i<p.identical.length;i+=100){
   ctx.active();const ids=p.identical.slice(i,i+100);
   removed+=await sdk.runTransaction(sdk.db,async tx=>{
    ctx.active();const m=await tx.get(ctx.marker);
    if(!structurallySame(m.data(),nextMarker))throw Error('儲存模式已變更，已停止清理');
    const current=await readTxDocs(tx,ctx,ids);ctx.active();
    let n=0;for(const id of ids){if(current.has(id)&&structurallySame(current.get(id),p.raw.get(id))){tx.delete(ctx.doc(id));n++;}}
    return n;
   });
  }
  ctx.active();
  const final=rawCatalog(await serverDocs(ctx.collection));ctx.active();
  if(!sameCatalog(overlayCatalog(base,new Map([...final].map(([id,data])=>[id,{...data,id}]))),p.original))throw Error('遷移期間資料已有變更，請核對備份；未覆寫新修改');
  return {...migrationSummary(p,base),removed,actualRemaining:final.size};
 }catch(e){if(switched)throw Error('分享模式已切換；保留備份，若清理中斷，原有相同定義仍可正常使用。'+errorText(e));throw e;}
 finally{legacyMigrationRunning=false;if(ctx.g===generation&&user?.uid===ctx.uid){await loadSession(user);}}
}
async function rollbackLegacyMigration(backup){
 throw publicRetiredError();
 const ctx=migrationContext();
 if(!overlayMode)throw Error('此帳號目前不是分享模式，不需要復原');
 legacyMigrationRunning=true;busy(true,'正在核對並復原舊動作庫…');
 try{
  const [manifest,base]=await Promise.all([getOverlayManifest(),getOverlayBase()]);
  const p=validateMigrationBackup(backup,ctx,manifest,base),expected=switchedMarker(backup);
  const [mark,snap]=await Promise.all([serverDoc(ctx.marker),serverDocs(ctx.collection)]);ctx.active();
  if(!structurallySame(mark.data(),expected))throw Error('只可使用此帳號對應的遷移備份復原');
  const current=rawCatalog(snap),hidden=new Set(p.hidden),identical=new Set(p.identical);
  // Do not overwrite later edits, new exercises or changed hidden markers.
  for(const [id,data] of current){if(p.raw.has(id)?!structurallySame(data,p.raw.get(id)):!hidden.has(id)||!structurallySame(data,exactHidden(id)))throw Error('遷移後已有動作修改，為避免覆蓋，已取消復原');}
  for(const id of p.hidden)if(!current.has(id))throw Error('隱藏狀態已變更，已取消復原');
  for(const id of p.raw.keys())if(!current.has(id)&&!identical.has(id))throw Error('私人動作已變更，已取消復原');
  const missing=p.identical.filter(id=>!current.has(id));
  // Restore identical definitions while the overlay is still active.
  for(let i=0;i<missing.length;i+=100){
   const ids=missing.slice(i,i+100);
   await sdk.runTransaction(sdk.db,async tx=>{
    ctx.active();const m=await tx.get(ctx.marker);
    if(!structurallySame(m.data(),expected))throw Error('儲存模式已變更');
    const rows=await readTxDocs(tx,ctx,ids);ctx.active();
    for(const id of ids){if(rows.has(id)&&!structurallySame(rows.get(id),p.raw.get(id)))throw Error('此動作已修改');if(!rows.has(id))tx.set(ctx.doc(id),p.raw.get(id));}
   });
  }
  const restored=rawCatalog(await serverDocs(ctx.collection));ctx.active();
  const expectedRows=new Map([...p.raw,...p.hidden.map(id=>[id,exactHidden(id)])]);
  if(!sameCatalog(restored,expectedRows))throw Error('復原前核對失敗，仍使用分享模式');
  await sdk.runTransaction(sdk.db,async tx=>{
   ctx.active();const m=await tx.get(ctx.marker);
   if(!structurallySame(m.data(),expected))throw Error('儲存模式已變更');
   const all=await readTxDocs(tx,ctx,[...expectedRows.keys()]);ctx.active();
   if(!sameCatalog(all,expectedRows))throw Error('其他裝置已修改動作，仍使用分享模式');
   for(const id of p.hidden)tx.delete(ctx.doc(id));
   tx.set(ctx.marker,backup.marker);
  });
  return {restored:p.raw.size};
 }finally{legacyMigrationRunning=false;if(ctx.g===generation&&user?.uid===ctx.uid){await loadSession(user);}}
}

/* Phase 3B follow-up: already-overlay accounts can compact exact duplicates.
 * This deliberately never changes the mode marker, public library, records,
 * gallery/settings, lists or hidden documents. Backups stay on the owner's device.
 */
const overlayCleanupSchema='cfitlog-overlay-cleanup-backup-v1';
function cleanupRawMap(documents,label){
 if(!Array.isArray(documents))throw Error('備份缺少 '+label);
 const rows=new Map();
 for(const entry of documents){
  const id=entry?.id,data=entry?.data;
  if(typeof id!=='string'||!id||id.includes('/')||rows.has(id)||!data||Array.isArray(data)||typeof data!=='object'||!jsonDefinition(data))throw Error('資料格式無法完整備份，已停止：'+label);
  rows.set(id,data);
 }
 return rows;
}
function cleanupExpanded(raw){return new Map([...raw].map(([id,data])=>[id,{...data,id}]));}
function overlayCleanupPlan(base,documents){
 const raw=cleanupRawMap(documents,'personalExercises');
 for(const [id,row] of raw){if(!validThumbnailId(id)||(Object.hasOwn(row,'id')&&row.id!==id))throw Error('動作 ID 不一致，已停止清理');}
 const expanded=cleanupExpanded(raw),before=overlayCatalog(base,expanded);
 const identical=[...raw].filter(([id,row])=>base.has(id)&&!Object.hasOwn(row,'_cfitHidden')&&!Object.hasOwn(row,'history')&&!Object.hasOwn(row,'rpe')&&structurallySame(base.get(id),expanded.get(id))).map(([id])=>id);
 const target=new Map(raw);for(const id of identical)target.delete(id);
 if(!sameCatalog(before,overlayCatalog(base,cleanupExpanded(target))))throw Error('清理模擬後動作內容不一致');
 const hidden=[...raw].filter(([,r])=>r._cfitHidden===true).length;
 const custom=[...raw].filter(([id,r])=>r._cfitHidden!==true&&!base.has(id)).length;
 return {raw,identical,target,before,summary:{publicCount:base.size,oldCount:raw.size,identical:identical.length,custom,modified:raw.size-identical.length-hidden-custom,hidden,remaining:target.size,effectiveCount:before.size}};
}
function cleanupContext(){
 const ctx=migrationContext();if(!overlayMode)throw Error('目前不是分享動作庫模式');
 return {...ctx,records:sdk.collection(sdk.db,'users',ctx.uid,'records'),settings:sdk.collection(sdk.db,'users',ctx.uid,'settings')};
}
async function assertCleanupBase(manifest){
 throw publicRetiredError();
 const res=await fetch(new URL(OVERLAY_MANIFEST,import.meta.url),{credentials:'omit',cache:'no-store'});
 if(!res.ok)throw Error('無法確認分享庫版本，清理已停止');
 const latest=await res.json();
 if(latest.schema!==3||latest.count!==manifest.count||!structurallySame(latest.files,manifest.files))throw Error('分享動作庫版本已更新，請重新整理並重新備份');
}
async function cleanupRead(ctx){
 const [p,r,s]=await Promise.all([serverDocs(ctx.collection),serverDocs(ctx.records),serverDocs(ctx.settings)]);ctx.active();
 const documents=snapshotDocuments(p),records=snapshotDocuments(r),settings=snapshotDocuments(s);
 const raw=cleanupRawMap(documents,'personalExercises'),recordMap=cleanupRawMap(records,'records'),settingMap=cleanupRawMap(settings,'settings');
 const marker=settingMap.get(migrationMarkerPath);
 if(marker?.initialized!==true||marker.mode!==OVERLAY_MODE||settingMap.get('migration')?.done!==true)throw Error('儲存模式或訓練紀錄初始化狀態已變更');
 return {documents,records,settings,raw,recordMap,settingMap,marker};
}
function cleanupValidateBackup(backup,ctx,manifest,base){
 if(backup?.schema!==overlayCleanupSchema||backup.uid!==ctx.uid||typeof backup.createdAt!=='string'||!Number.isFinite(Date.parse(backup.createdAt))||!structurallySame(backup.baseFiles,manifest.files))throw Error('備份帳號、格式或分享庫版本不符；未修改資料');
 const plan=overlayCleanupPlan(base,backup.documents),recordMap=cleanupRawMap(backup.records,'records'),settingMap=cleanupRawMap(backup.settings,'settings');
 const marker=settingMap.get(migrationMarkerPath);
 if(marker?.mode!==OVERLAY_MODE||marker.initialized!==true||settingMap.get('migration')?.done!==true)throw Error('備份的遷移狀態不符');
 return {plan,recordMap,settingMap,marker};
}
function cleanupUnchanged(current,verified){
 if(!sameCatalog(current.recordMap,verified.recordMap)||!sameCatalog(current.settingMap,verified.settingMap))throw Error('備份後訓練紀錄、圖片或清單設定已有變更，請重新備份；未覆寫其他資料');
}
function cleanupAllowedState(current,plan){
 // Accept an interrupted cleanup only if the sole missing documents are
 // exact duplicates from this same verified backup. Reject all other edits.
 for(const [id,row] of current){if(!plan.raw.has(id)||!structurallySame(row,plan.raw.get(id)))throw Error('備份後私人動作已有變更，已停止');}
 for(const id of plan.target.keys()){if(!current.has(id))throw Error('私人動作或隱藏標記已變更，已停止');}
}
async function previewOverlayCleanup(){
 throw publicRetiredError();
 const ctx=cleanupContext(),[manifest,base,current]=await Promise.all([getOverlayManifest(),getOverlayBase(),cleanupRead(ctx)]);ctx.active();await assertCleanupBase(manifest);ctx.active();
 const plan=overlayCleanupPlan(base,current.documents);
 return {summary:{...plan.summary,recordDocs:current.records.length,settingDocs:current.settings.length},backup:{schema:overlayCleanupSchema,uid:ctx.uid,createdAt:new Date().toISOString(),baseFiles:manifest.files,documents:current.documents,records:current.records,settings:current.settings}};
}
async function applyOverlayCleanup(backup,{restore=false}={}){
 throw publicRetiredError();
 const ctx=cleanupContext();legacyMigrationRunning=true;busy(true,restore?'正在核對並復原相同私人定義…':'正在核對並清理相同私人定義…');
 let changed=0;
 try{
  const [manifest,base]=await Promise.all([getOverlayManifest(),getOverlayBase()]);ctx.active();await assertCleanupBase(manifest);
  const verified=cleanupValidateBackup(backup,ctx,manifest,base),plan=verified.plan;
  const initial=await cleanupRead(ctx);cleanupUnchanged(initial,verified);cleanupAllowedState(initial.raw,plan);
  if(!sameCatalog(overlayCatalog(base,cleanupExpanded(initial.raw)),plan.before))throw Error('目前有效動作內容已變更，已停止');
  const ids=plan.identical.filter(id=>restore?!initial.raw.has(id):initial.raw.has(id));
  for(let i=0;i<ids.length;i+=100){
   ctx.active();await assertCleanupBase(manifest);ctx.active();const group=ids.slice(i,i+100);
   changed+=await sdk.runTransaction(sdk.db,async tx=>{
    ctx.active();const marker=await tx.get(ctx.marker);if(!structurallySame(marker.data(),verified.marker))throw Error('儲存模式已變更，已停止');
    const current=await readTxDocs(tx,ctx,group);ctx.active();
    for(const [id,row] of current){if(!structurallySame(row,plan.raw.get(id)))throw Error('其他裝置已修改動作，已停止清理；不會覆寫');}
    let n=0;for(const id of group){if(restore&&!current.has(id)){tx.set(ctx.doc(id),plan.raw.get(id));n++;}else if(!restore&&current.has(id)){tx.delete(ctx.doc(id));n++;}}
    return n;
   });
  }
  await assertCleanupBase(manifest);ctx.active();const final=await cleanupRead(ctx);cleanupUnchanged(final,verified);
  if(!sameCatalog(final.raw,restore?plan.raw:plan.target)||!sameCatalog(overlayCatalog(base,cleanupExpanded(final.raw)),plan.before))throw Error('完成後核對不一致，請保留備份；未覆寫其他資料');
  return {...plan.summary,removed:restore?0:changed,restored:restore?changed:0,actualRemaining:final.raw.size,recordDocs:final.records.length,settingDocs:final.settings.length};
 }catch(e){if(changed)throw Error('已有 '+changed+' 份相同定義完成'+(restore?'復原':'清理')+'；請保留備份並重新核對。'+errorText(e));throw e;}
 finally{legacyMigrationRunning=false;if(ctx.g===generation&&user?.uid===ctx.uid)await loadSession(user);}
}

// A detail edit is scoped to a single definition. Never diff or write workout history.
// Restore-default base: the owner-published shared copy for the designated
// member, otherwise the loaded public catalog row for pub-* exercises.
// Admin-manage mode edits the public row directly and has no member restore.
function definitionBase(id){
 if(user&&!ownerWorkspace()&&memberShared.has(id))return memberShared.get(id);
 if(!canManagePublic()&&String(id).startsWith('pub-')&&shared.has(id))return shared.get(id);
 return null;
}
function personalRow(id){
 return !user?localData?.definitions?.[id]:pendingPersonal.has(id)?pendingPersonal.get(id):personal.get(id);
}
// Definition fields only: name/description (zh+en), muscles, equipment.
// Video and photos are media and never count as a definition modification.
function definitionFields(row){
 const fields=window.StrengthApp?.editableDefinition;
 const base=fields?fields(withoutHistory(row||{})):{name:String(row?.name||'').trim(),description:String(row?.description||'').trim(),equipment:[...(row?.equipments||[])].sort(),primary:[...(row?.primaryMuscles||[])].sort(),secondary:[...(row?.secondaryMuscles||[])].sort(),primaryText:String(row?.primaryManual||'').trim(),secondaryText:String(row?.secondaryManual||'').trim()};
 const {video,...rest}=base;
 return {...rest,nameEn:String(row?.nameEn||'').trim(),descriptionEn:String(row?.descriptionEn||'').trim().replace(/\r\n?/g,'\n')};
}
function mediaFields(row){
 const url=v=>typeof v==='string'?v:'';
 return {imageStartUrl:url(row?.imageStartUrl),imageEndUrl:url(row?.imageEndUrl),thumbnailUrl:url(row?.thumbnailUrl),
  imageFrames:[...new Set((Array.isArray(row?.imageFrames)?row.imageFrames:[]).filter(x=>typeof x==='string'&&x))].sort()};
}
function baseVersionHash(base){
 const text=JSON.stringify(stable({d:definitionFields(base),m:mediaFields(base)}));
 let h=5381;for(let i=0;i<text.length;i++)h=((h<<5)+h+text.charCodeAt(i))>>>0;
 return 'b'+h.toString(36);
}
const definitionStateCache=new WeakMap();
function definitionState(id){
 const base=definitionBase(id);
 if(!base)return null;
 const row=personalRow(id),gallery=thumbnailOverrides.get(id)||emptyGallery();
 const hiddenSystem=[...(gallery.hiddenSystem||[])];
 if(!row||row._cfitHidden)
  return {base,row:row||null,gallery,definitionModified:false,mediaModified:hiddenSystem.length>0,videoPrivate:false,modified:hiddenSystem.length>0};
 let byBase=definitionStateCache.get(row);
 if(!byBase){byBase=new WeakMap();definitionStateCache.set(row,byBase);}
 let cached=byBase.get(base);
 if(!cached){
  // A stamped copy records whether the saved edit actually changed the
  // definition, so a later public update cannot mark an identical copy as
  // modified. Legacy unstamped copies compare against the current base and
  // any difference is conservatively treated as a personal modification.
  const definitionModified=row._cfitModified===true?true:row._cfitModified===false?false
   :!structurallySame(definitionFields(row),definitionFields(base));
  const mediaModified=row._cfitMediaModified===true?true:row._cfitMediaModified===false?false
   :!structurallySame(mediaFields(row),mediaFields(base));
  const videoPrivate=Object.hasOwn(row,'videoUrl')&&String(row.videoUrl||'')!==String(base.videoUrl||'');
  cached={definitionModified,mediaModified,videoPrivate};
  byBase.set(base,cached);
 }
 const mediaModified=cached.mediaModified||hiddenSystem.length>0;
 return {base,row,gallery,definitionModified:cached.definitionModified,mediaModified,
  videoPrivate:cached.videoPrivate,modified:cached.definitionModified||mediaModified};
}
// Display merge: unmodified field groups always show the latest base, so an
// identical or video-only personal copy never blocks public updates. The
// stored copy itself is left untouched until the user edits or restores.
function mergedWithBase(id,row){
 const st=definitionState(id);
 if(!st||!st.row||st.row._cfitHidden)return row;
 const out={...row};
 const take=(keys)=>{for(const k of keys)if(Object.hasOwn(st.base,k))out[k]=copy(st.base[k]);else delete out[k];};
 if(!st.definitionModified)take(['name','nameEn','description','descriptionEn','equipments','primaryMuscles','secondaryMuscles','primary','secondary','primaryManual','secondaryManual','large','detail']);
 if(!st.mediaModified)take(['imageStartUrl','imageEndUrl','thumbnailUrl','imageFrames']);
 take(['publicGallery','localizedText']);
 if(!Object.hasOwn(st.row,'videoUrl')&&Object.hasOwn(st.base,'videoUrl'))out.videoUrl=st.base.videoUrl;
 return out;
}
function personalDefaultKind(id){
 if(writesPublic(id))return 'managed';
 const st=definitionState(id);
 if(!st)return 'custom';
 return st.modified?'modified':'default';
}
function publicDefaultImageCount(base,row){
 const uploaded=normalizePublicGallery(base?.publicGallery).images.map(x=>x.url);
 const frames=[...new Set([row?.imageStartUrl,row?.imageEndUrl].filter(x=>typeof x==='string'&&x))];
 const urls=new Set([...uploaded,...frames]);
 if(!frames.length&&typeof row?.thumbnailUrl==='string'&&row.thumbnailUrl)urls.add(row.thumbnailUrl);
 return urls.size;
}
// Images that would newly return on restore must fit the per-exercise limit
// (default + private photos together). Private photos are never deleted
// automatically; a shortfall blocks the whole restore before any write.
function restoreShortfall(id,st){
 const gallery=st.gallery;
 const systemIds=window.StrengthApp?.systemGalleryIds?window.StrengthApp.systemGalleryIds(id):null;
 if(gallery.hiddenSystem.length&&!Array.isArray(systemIds))
  throw Error(startupT('請等待預設圖片資訊載入完成','Wait for default image information to load'));
 const defaults=(systemIds||[]).filter(x=>systemGalleryKeys.includes(x));
 const hiddenReturning=defaults.filter(x=>gallery.hiddenSystem.includes(x)).length;
 const visibleSystem=defaults.length-hiddenReturning;
 const publicNow=publicDefaultImageCount(st.base,st.row||st.base);
 const publicAfter=publicDefaultImageCount(st.base,st.base);
 const returning=hiddenReturning+Math.max(0,publicAfter-publicNow);
 const current=gallery.images.length+publicNow+visibleSystem;
 return Math.max(0,current+returning-galleryLimit());
}
async function clearHiddenSystem(id,g,uid){
 const ref=user?sdk.doc(sdk.db,'users',uid,'settings',thumbnailPrefix+id):null;
 const next=await privateSettingTransaction(ref,thumbnailPrefix+id,async tx=>{
  if(g!==generation||uid!==user?.uid)throw Error('帳號已變更');
  const snap=await tx.get(ref),v=normalizeGallery(snap.data());
  // Cover is kept as chosen: a private cover stays, a default cover simply
  // becomes visible again and follows the latest public image.
  v.hiddenSystem=[];
  tx.set(ref,v);return v;
 });
 if(g!==generation||uid!==user?.uid)throw Error('帳號已變更');
 thumbnailOverrides.set(id,next);
 window.StrengthApp?.refreshThumbnails?.();
}
async function changePersonalDefinition(before,edited=null){
 const id=String(before.id),g=generation,uid=user?.uid,mode=accountMode();
 const check=()=>{
  if(canManagePublic()||g!==generation||uid!==user?.uid||mode!==accountMode()||!isReady()||modeSwitching||repairingPublic||writesPublic(id))throw Error('帳號或模式已變更，請重新開啟動作');
 };
 check();
 if(!validThumbnailId(id)||edited&&String(edited.id)!==id)throw Error('動作 ID 無效');
 if(user){
  while(writing)await new Promise(resolve=>setTimeout(resolve,80));
  check();
  if(!await flush())throw Error('請先完成上一筆同步');
  check();
 }
 if(edited)delete edited._cfitMissingDefinition;
 const raw=currentCatalog().get(id);
 const display=isAdmin?displayedDefinition(id,raw):raw;
 if(!raw||!sameDefinition(before,display))throw Error('動作已變更，請重新開啟後再試');
 const base=definitionBase(id),st=definitionState(id);
 let value;
 if(!edited){
  // Restore defaults: name, description, muscles, equipment and photos go
  // back to the latest base; private photos and a private video link stay.
  if(!st||!st.modified)throw Error('沒有可恢復的個人修改');
  const shortfall=restoreShortfall(id,st);
  if(shortfall)throw Error(startupT(
   '預設圖片帶回後會超過圖片上限，請先自行刪除 '+shortfall+' 張私人照片騰出位置，再恢復預設；本次未做任何變更',
   'Restoring the default images would exceed the image limit. Delete '+shortfall+' private photo(s) first, then restore; nothing was changed'));
  value=st.videoPrivate
   ?{...privateDefinition(base),id,videoUrl:st.row.videoUrl,_cfitBaseHash:baseVersionHash(base),_cfitModified:false,_cfitMediaModified:false}
   :null;
 }else if(base){
  const definitionModified=!structurallySame(definitionFields(edited),definitionFields(base));
  const mediaModified=!structurallySame(mediaFields(edited),mediaFields(base));
  const videoPrivate=Object.hasOwn(edited,'videoUrl')&&String(edited.videoUrl||'')!==String(base.videoUrl||'');
  value=!definitionModified&&!mediaModified&&!videoPrivate?null
   :{...privateDefinition(edited),...(raw.localizedText&&!edited.localizedText?{localizedText:copy(raw.localizedText)}:{}),
     _cfitBaseHash:baseVersionHash(base),_cfitModified:definitionModified,_cfitMediaModified:mediaModified};
 }else{
  value={...privateDefinition(edited),...(raw.localizedText&&!edited.localizedText?{localizedText:copy(raw.localizedText)}:{})};
 }
 if(!user){
  const local=readLocal();
  if(!structurallySame(local.definitions[id],localData.definitions[id]))throw Error('動作已在其他分頁修改，請重新整理');
  if(value===null)delete local.definitions[id];else local.definitions[id]=value;
  storeLocal(local);
 }else{
  const ref=sdk.doc(sdk.db,'users',uid,'personalExercises',id);
  const expected=personal.get(id);
  if(!sameDefinition(currentCatalog().get(id),raw))throw Error('動作已變更，請重新開啟');
  await sdk.runTransaction(sdk.db,async tx=>{
   check();
   const existing=await tx.get(ref);
   check();
   if(!structurallySame(existing.exists()?{...existing.data(),id}:undefined,expected)||pendingPersonal.has(id))throw Error('動作已在其他裝置修改，請重新開啟');
   if(value===null){if(existing.exists())tx.delete(ref);}
   else if(!structurallySame(expected,value))tx.set(ref,value);
  });
  check();
  if(personal.get(id)===expected){if(value===null)personal.delete(id);else personal.set(id,value);}
 }
 if(!edited&&st.gallery.hiddenSystem.length)await clearHiddenSystem(id,g,uid);
 refresh();typeof scheduleShareSync==="function"&&scheduleShareSync();
}

// ===== Per-item sharing (viewer-only, all signed-in members) =====
const SM=()=>window.CFitSharingModel;
const shareDocId='sharing-state-v1';
let sharedIn=[],sharedOut=[],shareState={accepted:[],declined:[]},sharingLoaded=false,sharingError='',shareSyncTimer=null;
const shareT=(zh,en)=>document.documentElement.lang==='en'?en:zh;
const escShare=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sharingEnabled=()=>Boolean(user&&!canManagePublic()&&SM());
const acceptedSharedItems=()=>sharedIn.filter(x=>shareState.accepted.includes(x.id));
const declinedKey=item=>item.id+'@'+(item.inviteVersion||'');
const isDeclined=item=>shareState.declined.includes(declinedKey(item))||(!item.inviteVersion&&shareState.declined.includes(item.id));
const pendingSharedItems=()=>sharedIn.filter(x=>!shareState.accepted.includes(x.id)&&!isDeclined(x));
function acceptedSharedExerciseMap(){
 const out=new Map();
 if(!sharingEnabled())return out;
 for(const item of acceptedSharedItems())for(const e of item.exercises||[])
  out.set(String(e.id),{...copy(e),id:String(e.id),_cfitShared:true,_cfitSharedFrom:item.ownerName||item.ownerEmail,_cfitSharedItemId:item.id});
 return out;
}
const acceptedLibraryExerciseIds=()=>acceptedSharedItems().filter(x=>x.type==='library').flatMap(x=>(x.exercises||[]).map(e=>String(e.id)));
const sharedOutFor=(type,sourceKey)=>sharedOut.find(x=>x.type===type&&String(x.sourceKey)===String(sourceKey))||null;
async function loadSharing(g){
 if(!user||canManagePublic()||!sdk)return;
 const uid=user.uid,email=String(user.email||'').trim().toLowerCase();
 try{
  // Separate reads: a failure on one side must not hide the other.
  const [inRes,outRes]=await Promise.allSettled([
   sdk.getDocs(sdk.query(sdk.collection(sdk.db,'sharedItems'),sdk.where('memberEmails','array-contains',email))),
   sdk.getDocs(sdk.query(sdk.collection(sdk.db,'sharedItems'),sdk.where('ownerUid','==',uid))),
  ]);
  if(g!==generation||user?.uid!==uid)return;
  if(inRes.status==='rejected'&&outRes.status==='rejected')throw inRes.reason;
  sharedIn=inRes.status==='fulfilled'?inRes.value.docs.map(d=>({id:d.id,...d.data()})):[];
  sharedOut=outRes.status==='fulfilled'?outRes.value.docs.map(d=>({id:d.id,...d.data()})):[];
  sharingLoaded=true;
  sharingError=inRes.status==='rejected'?(inRes.reason?.code||'sharing-unavailable'):'';
 }catch(e){
  if(g!==generation||user?.uid!==uid)return;
  // Rules not published yet: sharing stays empty, nothing else breaks.
  sharedIn=[];sharedOut=[];sharingLoaded=true;sharingError=e?.code||'sharing-unavailable';
 }
 refresh();window.StrengthApp?.refreshLists?.();window.StrengthApp?.refreshRoutines?.();scheduleShareSync();
}
let shareReloadAt=0;
function reloadSharingThrottled(){
 if(!sharingEnabled()||Date.now()-shareReloadAt<30000)return;
 shareReloadAt=Date.now();void loadSharing(generation);
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)reloadSharingThrottled();});
window.addEventListener('focus',reloadSharingThrottled);
async function saveShareState(next){
 const uid=user?.uid,g=generation,ref=sdk.doc(sdk.db,'users',uid,'settings',shareDocId);
 await privateSettingTransaction(ref,shareDocId,async tx=>{
  if(g!==generation||user?.uid!==uid)throw Error('帳號已變更');
  await tx.get(ref);tx.set(ref,next);return next;
 });
 if(g!==generation||user?.uid!==uid)throw Error('帳號已變更');
 shareState=next;
 refresh();window.StrengthApp?.refreshLists?.();window.StrengthApp?.refreshRoutines?.();
}
// Fedb personal copies store English name/description; Chinese text lives in
// the fedb-zh asset keyed by externalSource.id, thumbnails in the system
// gallery keyed by exercise id. Resolve both into the bundled definition so
// recipients and copies keep the Chinese name and image.
function enrichSharedExercise(e){
 const out={...e};
 const t=window.MyFitLogFedbZh?.[e.externalSource?.id];
 if(t){
  if(t.zh&&(!out.name||out.name===t.en)){out.nameEn=out.nameEn||t.en;out.name=t.zh;}
  if(t.description&&(!out.description||/^[\x00-\x7F\s\W]*$/.test(out.description)))out.description=t.description;
 }
 const abs=url=>{if(!url||url.startsWith('data:'))return url||'';try{return new URL(url,window.location.href).href;}catch{return url;}};
 const frames=window.StrengthApp?.galleryUrlsFor?.(e.id);
 if(frames){
  if(frames.start&&!out.imageStartUrl)out.imageStartUrl=abs(frames.start);
  if(frames.end&&!out.imageEndUrl)out.imageEndUrl=abs(frames.end);
 }
 if(!out.thumbnailUrl){
  const url=abs(window.StrengthApp?.thumbnailUrlFor?.(e.id)||thumbnailOverrides.get(String(e.id))?.images?.[0]?.url||'');
  if(url)out.thumbnailUrl=url;
 }
 return out;
}
function sharePayloadFor(type,sourceKey){
 const catalog=currentCatalog();
 const enrich=rows=>rows.map(e=>enrichSharedExercise(e));
 if(type==='library'){
  const ids=customIds()||[];
  return {title:shareT('新增動作','Created exercises'),icon:'brand',
   payload:{exerciseIds:ids},exercises:enrich(SM().bundledExercises(ids,catalog))};
 }
 if(type==='list'){
  const folder=exerciseLists.find(x=>x.id===sourceKey);
  if(!folder)return null;
  return {title:folder.name,icon:folder.icon,
   payload:{exerciseIds:[...folder.exerciseIds]},exercises:enrich(SM().bundledExercises(folder.exerciseIds,catalog))};
 }
 const plan=routinePlans.find(x=>x.id===sourceKey);
 if(!plan)return null;
 return {title:plan.title,icon:'brand',payload:{plan:copy(plan)},
  exercises:enrich(SM().bundledExercises(plan.items.map(x=>x.exerciseId),catalog))};
}
async function emailDigestHex(email){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('cfitlog-vip-v1:'+email));
 return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}
async function shareWith(type,sourceKey,rawEmail){
 if(!sharingEnabled())throw Error(shareT('請先登入','Sign in first'));
 const v=SM().validateShareEmail(rawEmail,user.email);
 if(!v.ok)throw Error(v.error==='self'?shareT('不能分享給自己','You cannot share with yourself'):shareT('Email 格式不正確','Invalid email format'));
 const built=sharePayloadFor(type,sourceKey);
 if(!built)throw Error(shareT('要分享的內容已不存在','The item no longer exists'));
 const existing=sharedOutFor(type,sourceKey);
 const members=[...new Set([...(existing?.memberEmails||[]),v.email])];
 if(members.length>SM().publisherCapFor(accountMode()))throw Error(shareT('已達分享人數上限（一般會員每份最多 2 人、VIP 10 人）','Recipient limit reached (2 per item for members, 10 for VIP)'));
 const doc=SM().buildSharedDoc({type,sourceKey,...built,
  owner:{uid:user.uid,email:user.email,name:user.displayName||user.email},
  memberEmails:members,revision:(existing?.revision||0)+1,now:new Date().toISOString()});
 doc.inviteVersion=Date.now();
 const id=existing?.id||SM().sharedDocId(user.uid,type,sourceKey);
 await sdk.setDoc(sdk.doc(sdk.db,'sharedItems',id),doc);
 const row={id,...doc};
 sharedOut=existing?sharedOut.map(x=>x.id===id?row:x):[...sharedOut,row];
 window.StrengthApp?.refreshLists?.();window.StrengthApp?.refreshRoutines?.();
 return row;
}
async function removeShareMember(itemId,email){
 const item=sharedOut.find(x=>x.id===itemId);if(!item)return;
 const members=item.memberEmails.filter(x=>x!==email);
 if(!members.length)return cancelShare(itemId);
 const doc={...item,memberEmails:members,revision:(item.revision||1)+1,updatedAt:new Date().toISOString()};
 delete doc.id;
 await sdk.setDoc(sdk.doc(sdk.db,'sharedItems',itemId),doc);
 sharedOut=sharedOut.map(x=>x.id===itemId?{id:itemId,...doc}:x);
 window.StrengthApp?.refreshLists?.();window.StrengthApp?.refreshRoutines?.();
}
async function cancelShare(itemId){
 await sdk.deleteDoc(sdk.doc(sdk.db,'sharedItems',itemId));
 sharedOut=sharedOut.filter(x=>x.id!==itemId);
 window.StrengthApp?.refreshLists?.();window.StrengthApp?.refreshRoutines?.();
}
// Owner edits sync to shared docs (live). No shared items -> zero writes.
function scheduleShareSync(){
 if(!sharingEnabled()||!sharedOut.length)return;
 clearTimeout(shareSyncTimer);
 shareSyncTimer=setTimeout(()=>{void syncSharedOut().catch(()=>{});},600);
}
async function syncSharedOut(){
 if(!sharingEnabled())return;
 for(const item of [...sharedOut]){
  try{
  const built=sharePayloadFor(item.type,item.sourceKey);
  // Source deleted -> remove the share so recipients lose it too. Only
  // prune once the owner's own data has loaded, never on a cold start.
  if(!built){
   if(isReady()&&thumbnailReady)await cancelShare(item.id);
   else{clearTimeout(shareSyncTimer);shareSyncTimer=setTimeout(()=>{void syncSharedOut().catch(()=>{});},2000);}
   continue;
  }
  const doc=SM().buildSharedDoc({type:item.type,sourceKey:item.sourceKey,...built,
   owner:{uid:user.uid,email:user.email,name:user.displayName||user.email},
   memberEmails:item.memberEmails,revision:(item.revision||1)+1,updatedAt:new Date().toISOString()});
   if(item.inviteVersion)doc.inviteVersion=item.inviteVersion;
  const strip=x=>JSON.stringify([x.title,x.icon,x.payload,x.exercises,x.memberEmails]);
  if(strip(doc)===strip(item))continue;
  await sdk.setDoc(sdk.doc(sdk.db,'sharedItems',item.id),doc);
  sharedOut=sharedOut.map(x=>x.id===item.id?{id:item.id,...doc}:x);
  }catch(e){/* one bad share must not block pruning the others */}
 }
}
async function acceptShare(itemId){
 const item=sharedIn.find(x=>x.id===itemId);if(!item)return;
 const check=SM().acceptCheck(item,acceptedSharedItems(),accountMode());
 if(!check.ok){
  const bad=check.checks.find(c=>c.shortfall>0);
  throw Error(shareT('分享名額不足：需要 '+bad.need+'、剩餘 '+Math.max(0,bad.remaining)+'、還差 '+bad.shortfall+'，只能預覽',
   'Shared allowance exceeded: need '+bad.need+', remaining '+Math.max(0,bad.remaining)+', short '+bad.shortfall+'. Preview only.'));
 }
 await saveShareState({accepted:[...new Set([...shareState.accepted,itemId])],
  declined:shareState.declined.filter(x=>x!==itemId&&!x.startsWith(itemId+'@'))});
}
// Declining/leaving also removes the recipient from the owner's member list
// (rules allow a member to remove only their own email).
async function removeSelfFromShare(itemId){
 const item=sharedIn.find(x=>x.id===itemId);
 const email=String(user?.email||'').toLowerCase();
 if(!item||!email||!sdk)return;
 const members=(item.memberEmails||[]).filter(e=>String(e).toLowerCase()!==email);
 await sdk.setDoc(sdk.doc(sdk.db,'sharedItems',itemId),
  {memberEmails:members,updatedAt:new Date().toISOString()},{merge:true});
 sharedIn=sharedIn.filter(x=>x.id!==itemId);
}
async function declineShare(itemId){
 const item=sharedIn.find(x=>x.id===itemId);
 await removeSelfFromShare(itemId);
 await saveShareState({accepted:shareState.accepted.filter(x=>x!==itemId),
  declined:[...new Set([...shareState.declined,item?declinedKey(item):itemId])]});
}
async function leaveShare(itemId){
 await removeSelfFromShare(itemId);
 await saveShareState({accepted:shareState.accepted.filter(x=>x!==itemId),declined:shareState.declined});
}
function copyContext(){
 const catalog=currentCatalog();
 return {ownIds:new Set([...catalog].filter(([id,e])=>!e._cfitShared&&!e._cfitMissingDefinition).map(([id])=>id)),
  ownNames:new Set([...catalog.values()].filter(e=>!e._cfitShared).flatMap(e=>[e.name,e.localizedText?.['zh-Hant']?.name,e.localizedText?.zh?.name].filter(Boolean).map(n=>String(n).trim().toLowerCase()))),
  counts:{exercises:quotaCount()||0,lists:exerciseLists.length,routines:routinePlans.length},
  limits:{exercises:exerciseLimit(),lists:listLimit(),routines:routineLimit()},
  newId:p=>p+'-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10),
  suffix:n=>shareT(n===1?'（副本）':'（副本'+n+'）',n===1?' (copy)':' (copy '+n+')')};
}
function quotaError(checks){
 const bad=checks.find(c=>c.shortfall>0);
 const label={exercises:shareT('自建動作','created exercises'),lists:shareT('自建清單','lists'),routines:shareT('自建課表','routines')}[bad.kind];
 return Error(shareT(label+'配額不足：需要 '+bad.need+'、剩餘 '+Math.max(0,bad.remaining)+'、還差 '+bad.shortfall,
  'Not enough '+label+' quota: need '+bad.need+', remaining '+Math.max(0,bad.remaining)+', short '+bad.shortfall));
}
async function copySharedItem(itemId,onlyExerciseId=null){
 const item=acceptedSharedItems().find(x=>x.id===itemId);
 if(!item)throw Error(shareT('分享內容已不存在','Shared item unavailable'));
 const plan=SM().copyPlan({...item,exercises:(item.exercises||[]).map(e=>enrichSharedExercise(e))},copyContext(),onlyExerciseId);
 if(!plan.ok)throw quotaError(plan.checks);
 if(plan.toCopy.length)await writePersonalMutations(plan.toCopy.map(x=>[x.newId,x.definition]));
 if(onlyExerciseId)return plan.idMap[String(onlyExerciseId)];
 if(item.type==='routine'){
  const src=item.payload.plan;
  const newPlan={...copy(src),id:'rt-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10),
   title:SM().uniqueName(src.title,new Set(routinePlans.map(x=>x.title.trim().toLowerCase())),copyContext().suffix),
   items:src.items.map(x=>{const copied=plan.toCopy.find(y=>y.fromId===String(x.exerciseId));return {...x,exerciseId:plan.idMap[String(x.exerciseId)]||x.exerciseId,nameSnapshot:copied?copied.definition.name.slice(0,240):x.nameSnapshot};})};
  await mutateRoutines({type:'save',id:newPlan.id,expectedRevision:null,revision:'rev-'+Date.now().toString(36),plan:newPlan});
 }else{
  const id='list-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);
  const name=SM().uniqueName(item.title,new Set(exerciseLists.map(x=>x.name.trim().toLowerCase())),copyContext().suffix);
  await mutateLists({type:'create',id,name,icon:item.icon||'brand'});
  const ids=(item.payload.exerciseIds||[]).map(x=>plan.idMap[String(x)]||String(x));
  if(ids.length)await mutateLists({type:'add',id,exerciseIds:ids});
 }
 scheduleShareSync();
 return plan;
}
// Adding a shared exercise to own list/routine copies it into own quota.
async function ensureOwnExercise(id){
 const row=currentCatalog().get(String(id));
 if(!row?._cfitShared)return String(id);
 return copySharedItem(row._cfitSharedItemId,String(id));
}
function shareSubtitle(item){
 return shareT((item.ownerName||item.ownerEmail)+' 分享','Shared by '+(item.ownerName||item.ownerEmail));
}
const sharedExpanded=new Set();
function sharedRoutineCardHtml(item,accepted,menu){
 const plan=item.payload?.plan||{items:[]},items=plan.items||[];
 const sets=items.reduce((n,x)=>n+(x.sets?.length||0),0);
 const bundled=new Map((item.exercises||[]).map(e=>[String(e.id),e]));
 const catalog=currentCatalog();
 const nameOf=x=>{const e=bundled.get(String(x.exerciseId))||catalog.get(String(x.exerciseId));return e?(shareT(e.name||x.nameSnapshot||'',e.nameEn||e.name||x.nameSnapshot||'')):x.nameSnapshot||'';};
 const thumbOf=x=>{const e=bundled.get(String(x.exerciseId));const url=e?.imageStartUrl||e?.thumbnailUrl||window.StrengthApp?.thumbnailUrlFor?.(String(x.exerciseId))||'';
  return '<span class="rt-plan-thumb" title="'+escShare(nameOf(x))+'">'+(url?'<span class="exercise-thumb"><img src="'+escShare(url)+'" alt="" loading="lazy"></span>':'<span class="exercise-thumb"></span>')+'<small>'+(x.sets?.length||0)+' '+shareT('組','sets')+'</small></span>';};
 const open=sharedExpanded.has(item.id);
 const muscleOf=x=>{const e=bundled.get(String(x.exerciseId))||catalog.get(String(x.exerciseId));return e?(e.primary||(e.primaryMuscles||[]).join('、')):'';};
 const setLine=x=>{const groups=[];for(const st of x.sets||[]){const key=[st.type,st.side,st.kg,st.reps,st.repsMax,st.seconds].join('|');const g=groups.find(y=>y.key===key);if(g)g.n++;else groups.push({key,st,n:1});}
  return groups.map(({st,n})=>{const kg=st.kg==null?'':st.kg+' kg × ';const reps=x.mode==='time'?(st.seconds??'—')+' '+shareT('秒','sec'):x.mode==='range'?((st.reps??'—')+'–'+(st.repsMax??'—')+' '+shareT('下','reps')):((st.reps??'—')+' '+shareT('下','reps'));const side=st.side==='right'?shareT('（右側）',' (Right)'):st.side==='left'?shareT('（左側）',' (Left)'):'';return kg+reps+' × '+n+' '+shareT('組','sets')+side;});};
 const detail=open?'<div class="rt-plan-detail">'+items.map((x,i)=>'<div class="rt-plan-ex">'+thumbOf(x)+'<div class="rt-plan-ex-main"><span class="rt-plan-ex-no">'+String(i+1).padStart(2,'0')+'.</span><strong data-cfit-user-text>'+escShare(nameOf(x))+'</strong><small>'+escShare(muscleOf(x))+'</small>'+(x.note?'<small class="rt-plan-note" data-cfit-user-text>'+escShare(x.note)+'</small>':'')+'<div class="rt-plan-sets">'+setLine(x).map(l=>'<span>'+escShare(l)+'</span>').join('')+'</div></div></div>').join('')+'</div>'
  :'<div class="rt-plan-thumbs">'+items.map(thumbOf).join('')+'</div><div class="rt-plan-preview" data-cfit-user-text>'+escShare(items.slice(0,4).map(nameOf).join(' · ')+(items.length>4?' …':''))+'</div>';
 const bottom=accepted?''
  :'<div class="rt-actions" style="flex-wrap:nowrap"><button type="button" class="btn primary" style="white-space:nowrap;flex:1;background:#ff7900;color:#fff;border-color:#ff7900" data-share-action="accept" data-share-id="'+escShare(item.id)+'">'+shareT('接受','Accept')+'</button>'
   +'<button type="button" class="btn" style="white-space:nowrap;flex:1" data-share-action="decline" data-share-id="'+escShare(item.id)+'">'+shareT('拒絕','Decline')+'</button></div>';
 return '<article class="rt-card rt-plan'+(open?' rt-plan-open':'')+'" data-shared-card="'+escShare(item.id)+'"><div class="rt-plan-head"><div><h3 data-cfit-user-text>'+escShare(item.title)+'</h3>'
  +'<small class="muted">'+items.length+' '+shareT('動作','exercises')+' · '+sets+' '+shareT('組','sets')+' · '+escShare(shareSubtitle(item))+(accepted?'':'・'+shareT('邀請','Invite'))+'</small></div>'
  +'<div class="rt-plan-head-btns" style="margin-right:'+(accepted?'44px':'0')+'"><button type="button" class="rt-btn subtle" data-share-action="toggle" data-share-id="'+escShare(item.id)+'" aria-expanded="'+open+'">'+(open?shareT('收合 ▴','Collapse ▴'):shareT('展開 ▾','Expand ▾'))+'</button>'+menu+'</div></div>'
  +detail+bottom+'</article>';
}
function sharedCardHtml(item,kind){
 const accepted=shareState.accepted.includes(item.id);
 const count=item.type==='routine'?(item.payload?.plan?.items?.length||0):(item.payload?.exerciseIds?.length||0);
 const unit=item.type==='routine'?shareT(count+' 個動作',count+' exercises'):shareT(count+' 個動作',count+' exercises');
 const menu=accepted?'<details class="rt-plan-menu cfit-share-menu"><summary aria-label="'+shareT('更多操作','More actions')+'">⋯</summary><div class="rt-plan-menu-list">'
  +'<button type="button" class="rt-btn" data-share-action="copy" data-share-id="'+escShare(item.id)+'">'+shareT('複製成我的','Copy to mine')+'</button>'
  +'<button type="button" class="rt-btn remove" data-share-action="leave" data-share-id="'+escShare(item.id)+'">'+shareT('退出分享','Leave share')+'</button></div></details>':'';
 const invite=accepted?'':'<div class="rt-actions" style="flex-wrap:nowrap">'
  +'<button type="button" class="btn primary small" style="white-space:nowrap;flex:1;padding-inline:6px" data-share-action="accept" data-share-id="'+escShare(item.id)+'">'+shareT('接受','Accept')+'</button>'
  +'<button type="button" class="btn small" style="white-space:nowrap;flex:1;padding-inline:6px" data-share-action="decline" data-share-id="'+escShare(item.id)+'">'+shareT('拒絕','Decline')+'</button></div>';
 const start=accepted&&item.type==='routine'?'<div class="rt-actions"><button type="button" class="btn primary small" data-share-action="start" data-share-id="'+escShare(item.id)+'">▶ '+shareT('開始訓練','Start workout')+'</button></div>':'';
 if(kind==='list'){
  return '<article class="cfit-folder-card" data-shared-card="'+escShare(item.id)+'"><button type="button" class="cfit-folder-open" data-share-action="open" data-share-id="'+escShare(item.id)+'">'
   +'<svg class="cfit-list-icon" viewBox="0 0 64 64" aria-hidden="true"><use href="./assets/cfitlog-list-icons.svg?v=20261218-list1#'+(['arm','core','leg','yoga','brand'].includes(item.icon)?item.icon:'brand')+'"></use></svg><strong data-cfit-user-text>'+escShare(item.title)+'</strong><span class="muted">'+unit+'</span>'
   +'<span class="muted">'+escShare(shareSubtitle(item))+(accepted?'':'・'+shareT('邀請','Invite'))+'</span></button>'+menu+invite+'</article>';
 }
 return sharedRoutineCardHtml(item,accepted,menu);
}
function sharingSectionHtml(kind){
 if(!sharingEnabled())return '';
 const items=sharedIn.filter(x=>kind==='list'?x.type!=='routine':x.type==='routine')
  .filter(x=>!isDeclined(x));
 if(!items.length){
  if(kind==='list'&&sharingError)return '<div class="cfit-list-head" style="margin-top:18px"><h2>'+shareT('分享給我的','Shared with me')+'</h2></div>'
   +'<p class="muted">'+shareT('分享資料載入失敗（'+sharingError+'），請重新整理或稍後再試。','Failed to load shared items ('+sharingError+'). Please refresh or try again later.')+'</p>';
  return '';
 }
 const cards=items.map(x=>sharedCardHtml(x,kind)).join('');
 return '<div class="cfit-list-head" style="margin-top:18px"><h2>'+shareT('分享給我的','Shared with me')+'</h2></div>'
  +(kind==='list'?'<div class="cfit-folder-grid">'+cards+'</div>':'<div class="rt-plans">'+cards+'</div>');
}
function shareDialog(){
 let dlg=document.getElementById('cfitShareDialog');
 if(!dlg){dlg=document.createElement('dialog');dlg.id='cfitShareDialog';dlg.className='cfit-list-dialog';document.body.appendChild(dlg);}
 return dlg;
}
function openShareDialog(type,sourceKey){
 if(!sharingEnabled())return;
 const dlg=shareDialog(),existing=sharedOutFor(type,sourceKey);
 const members=(existing?.memberEmails||[]).map(email=>'<div class="cfit-list-head"><span>'+escShare(email)+'・'+shareT('檢視者','Viewer')+'</span>'
  +'<button type="button" class="btn small danger" data-share-remove="'+escShare(email)+'">'+shareT('移除','Remove')+'</button></div>').join('');
 dlg.innerHTML='<h3>'+shareT('分享','Share')+'</h3>'
  +'<p class="muted">'+shareT('對方是檢視者：可查看、使用、複製成自己的，不能修改你的原份。','Viewer only: they can view, use and copy, but cannot modify your original.')+'</p>'
  +members
  +'<label class="label">'+shareT('對方 Email','Recipient email')+'<input class="input" id="cfitShareEmail" type="email" placeholder="name@example.com"></label>'
  +'<p class="rt-warning" data-share-error hidden></p>'
  +'<div class="rt-actions" style="justify-content:flex-end">'
  +(existing?'<button type="button" class="btn small danger" data-share-cancel>'+shareT('取消分享','Stop sharing')+'</button>':'')
  +'<button type="button" class="btn small" data-share-close>'+shareT('關閉','Close')+'</button>'
  +'<button type="button" class="btn primary small" data-share-send>'+shareT('分享','Share')+'</button></div>';
 const err=dlg.querySelector('[data-share-error]');
 const fail=e=>{err.hidden=false;err.textContent=e.message||String(e);};
 dlg.querySelector('[data-share-close]').onclick=()=>dlg.close();
 dlg.querySelector('[data-share-send]').onclick=async()=>{
  try{await shareWith(type,sourceKey,dlg.querySelector('#cfitShareEmail').value);dlg.close();
   window.StrengthApp?.notifySyncError?.(shareT('已分享，對方接受後出現在「分享給我的」','Shared. It appears under "Shared with me" after they accept.'));
  }catch(e){fail(e);}
 };
 dlg.querySelectorAll('[data-share-remove]').forEach(b=>b.onclick=async()=>{
  try{await removeShareMember(existing.id,b.dataset.shareRemove);openShareDialog(type,sourceKey);}catch(e){fail(e);}
 });
 const cancel=dlg.querySelector('[data-share-cancel]');
 if(cancel)cancel.onclick=async()=>{try{await cancelShare(existing.id);dlg.close();}catch(e){fail(e);}};
 if(!dlg.open)dlg.showModal();
}
function openSharedDetail(itemId){
 const item=sharedIn.find(x=>x.id===itemId);if(!item)return;
 const accepted=shareState.accepted.includes(itemId);
 const dlg=shareDialog();
 const byId=new Map((item.exercises||[]).map(e=>[String(e.id),e]));
 const ids=SM().itemExerciseIds(item);
 const en=document.documentElement.lang==='en';
 const rows='<div class="cfit-folder-exercises cfit-shared-exercises">'+ids.map(id=>{
  const e=byId.get(id)||currentCatalog().get(id);
  const loc=e?.localizedText?.[en?'en':'zh-Hant']||e?.localizedText?.zh||null;
  const name=e?(en?(e.nameEn||loc?.name||e.name):(loc?.name||e.name)):id;
  const img=e?(e.imageStartUrl||e.detail||e.large||e.imageFrames?.[0]||''):'';
  const muscles=e?(e.primary||''):'';
  return '<div class="cfit-folder-exercise"><div class="cfit-folder-exercise-link">'
   +'<span class="exercise-thumb">'+(img?'<img loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="" src="'+escShare(img)+'">':'')+'</span>'
   +'<span class="cfit-folder-exercise-copy"><strong data-cfit-user-text>'+escShare(name)+'</strong>'
   +(muscles?'<small class="muted">'+escShare(muscles)+'</small>':'')+'</span></div>'
   +(accepted&&byId.has(id)?'<button type="button" class="btn small cfit-shared-copy-ex" data-share-copy-ex="'+escShare(id)+'">'+shareT('複製到我的新增動作','Copy to my exercises')+'</button>':'')
   +'</div>';
 }).join('')+'</div>';
 dlg.classList.add('cfit-shared-detail');dlg.innerHTML='<h3 data-cfit-user-text>'+escShare(item.title)+'</h3>'
  +'<p class="muted">'+escShare(shareSubtitle(item))+'</p>'+rows
  +'<p class="rt-warning" data-share-error hidden></p>'
  +'<div class="rt-actions" style="justify-content:flex-end">'
  +(accepted?'<button type="button" class="btn small" data-share-copy-all>'+shareT('複製成我的','Copy to mine')+'</button>'
    :'<button type="button" class="btn primary small" data-share-accept>'+shareT('接受','Accept')+'</button>')
  +'<button type="button" class="btn small" data-share-close>'+shareT('關閉','Close')+'</button></div>';
 const err=dlg.querySelector('[data-share-error]');
 const fail=e=>{err.hidden=false;err.textContent=e.message||String(e);};
 dlg.querySelector('[data-share-close]').onclick=()=>dlg.close();
 dlg.querySelectorAll('[data-share-copy-ex]').forEach(b=>b.onclick=async()=>{
  try{await copySharedItem(itemId,b.dataset.shareCopyEx);
   window.StrengthApp?.notifySyncError?.(shareT('已複製到我的新增動作','Copied to your exercises'));}catch(e){fail(e);}
 });
 const copyAll=dlg.querySelector('[data-share-copy-all]');
 if(copyAll)copyAll.onclick=async()=>{try{await copySharedItem(itemId);dlg.close();
  window.StrengthApp?.notifySyncError?.(shareT('已複製成我的','Copied to yours'));}catch(e){fail(e);}};
 const accept=dlg.querySelector('[data-share-accept]');
 if(accept)accept.onclick=async()=>{try{await acceptShare(itemId);dlg.close();}catch(e){fail(e);}};
 if(!dlg.open)dlg.showModal();
}
if(typeof document!=='undefined'&&document.addEventListener)document.addEventListener('click',async ev=>{
 const b=ev.target.closest('[data-share-action]');if(!b)return;
 const action=b.dataset.shareAction,id=b.dataset.shareId;
 try{
  if(action==='open'||action==='preview'){
   const it=sharedIn.find(x=>x.id===id);
   if(it&&it.type!=='routine')document.dispatchEvent(new CustomEvent('cfit-open-shared',{detail:{id}}));
   else openSharedDetail(id);
  }
  else if(action==='toggle'){sharedExpanded.has(id)?sharedExpanded.delete(id):sharedExpanded.add(id);window.StrengthApp?.refreshRoutines?.();}
  else if(action==='accept')await acceptShare(id);
  else if(action==='decline')await declineShare(id);
  else if(action==='leave'){if(confirm(shareT('退出這個分享？已複製的副本不受影響。','Leave this share? Your copies are kept.')))await leaveShare(id);}
  else if(action==='copy'){await copySharedItem(id);window.StrengthApp?.notifySyncError?.(shareT('已複製成我的','Copied to yours'));}
  else if(action==='start'){
   const item=acceptedSharedItems().find(x=>x.id===id);
   if(item)await window.CFitWorkoutUI?.start(copy(item.payload.plan),()=>window.StrengthApp?.refreshRoutines?.(),{sharedItemId:id});
  }
 }catch(e){window.StrengthApp?.notifySyncError?.(e.message||String(e));}
});
function exerciseUsage(id){
 const exId=String(id);
 return {lists:exerciseLists.filter(x=>x.exerciseIds.includes(exId)).length,
  routines:routinePlans.filter(pl=>pl.items.some(x=>String(x.exerciseId)===exId)).length};
}
async function deleteOwnExercise(id){
 const exId=String(id);
 if(canManagePublic())throw Error('管理員模式不能刪除個人動作');
 // 1) Remove from every custom list. 2) Remove the item from routines
 // (that exercise's sets disappear from the plan). Records are kept.
 await mutateLists({type:'removeExerciseEverywhere',exerciseId:exId});
 for(const plan of routinePlans.filter(pl=>pl.items.some(x=>String(x.exerciseId)===exId))){
  const next={...copy(plan),items:plan.items.filter(x=>String(x.exerciseId)!==exId)};
  await mutateRoutines({type:'save',id:plan.id,expectedRevision:plan.revision??null,
   revision:'rev-'+Date.now().toString(36)+Math.random().toString(36).slice(2,6),plan:next});
 }
 // 3) Delete/hide the definition itself.
 if(!user){
  const data=readLocal();delete data.definitions[exId];storeLocal(data);refresh();
 }else{
  await writePersonalMutations([[exId,memberShared.has(exId)?{id:exId,_cfitHidden:true}:null]]);
 }
 scheduleShareSync();
}
async function copySharedExercises(itemId,exerciseIds){
 let copied=0;
 for(const exId of exerciseIds){await copySharedItem(itemId,String(exId));copied++;}
 return copied;
}
window.CFitSharing={openShareDialog,sharingSectionHtml,sharedOutFor,ensureOwnExercise,copySharedExercises,
 getItem:id=>{const it=sharedIn.find(x=>x.id===id);return it?copy(it):null;},
 isAccepted:id=>shareState.accepted.includes(id),
 acceptItem:id=>acceptShare(id),
 copyItem:id=>copySharedItem(id),
 subtitle:item=>shareSubtitle(item),
 get enabled(){return sharingEnabled();},get loaded(){return sharingLoaded;},get error(){return sharingError;}};


window.CloudTraining={deleteOwnExercise,exerciseUsage,get publicCopy(){return copy(publicCopy);},get copyReady(){return copyReady;},savePublicCopy,editPublicExercise,getPublicCatalog:()=>canManagePublic()?[...shared].filter(([id])=>String(id).startsWith('pub-')).map(([id,e])=>({...copy(e),id})):[] ,changePersonalDefinition,personalDefaultKind,definitionState:((id)=>{const st=definitionState(id);return st?{definitionModified:st.definitionModified,mediaModified:st.mediaModified,videoPrivate:st.videoPrivate,modified:st.modified}:null;}),setAccountMode,quotaInfo,getCustomIds:()=>customIds()||[],repairPublicCatalog,migratePublicMuscleAudit,separateOwnerCatalog,publishMemberShared,get imageLimit(){return galleryLimit();},get ownerWorkspace(){return ownerWorkspace();},isPublicEdit:writesPublic,get mode(){return accountMode();},get isPreview(){return false;},get signedIn(){return !!authenticatedUser;},get canUse(){return !!user||localReady;},get isLocal(){return !user;},previewLegacyMigration,applyLegacyMigration,rollbackLegacyMigration,previewOverlayCleanup,applyOverlayCleanup,get adminDailyMode(){return !!user&&isAdmin&&adminDaily;},get storageMode(){return !user?'guest':isAdmin?(adminDaily?'admin-daily':'admin-manage'):overlayMode?'overlay-v3':'snapshot-v2';},getPerformanceStats:metrics,get thumbnailError(){return thumbnailError;},get thumbnailReady(){return (!!user||localReady)&&thumbnailReady;},getGallery:id=>!canManagePublic()&&(user||localReady)?copy(thumbnailOverrides.get(id)||emptyGallery()):emptyGallery(),getPublicGallery,getPublicText,mutatePublicGallery,publicGalleryLimit,mutateGallery,getLists:()=>user||localReady?copy(visibleLists()):[],mutateLists,getRoutines:()=>routinesReady()?copy(routinePlans):[],mutateRoutines,getWorkoutSession:()=>workoutSessionReady()?copy(workoutSession):null,mutateWorkoutSession,get workoutSessionReady(){return workoutSessionReady();},get workoutSessionError(){return workoutSessionError;},get routineLimit(){return routineLimit();},get listLimit(){return listLimit();},get routinesReady(){return routinesReady();},get routineError(){return routineError;},get listsReady(){return (!!user||localReady)&&thumbnailReady;},importBaseCatalog,onLocalSave,flushNow:flush,syncExerciseFromPublic,inspectPublicRestore,restorePersonalFromPublic,updatePublicCatalog,get publicCatalogInfo(){return {total:publicCatalogTotal,checkedAt:publicCatalogCheckedAt,busy:Boolean(publicUpdatePromise),retained:[...retainedPublicIds]};},
 get hasUser(){return !!user;},get isAdmin(){return canManagePublic();},get configured(){return configured;},get favoriteScope(){return canManagePublic()?'public-admin':user?.uid||(localReady?localScope():null);},
 get ready(){return isReady();},get recovery(){return Boolean(user&&isAdmin&&!catalogReady&&recovery.size);}
};
window.addEventListener('beforeunload',event=>{if(user&&(legacyMigrationRunning||writing||pendingShared.size||pendingPersonal.size||pendingRecords.size)){event.preventDefault();event.returnValue='';}});
async function loadFirebaseModules(){
 const v='12.19.0';
 return Promise.all([
  import(`https://www.gstatic.com/firebasejs/${v}/firebase-app.js`),
  import(`https://www.gstatic.com/firebasejs/${v}/firebase-auth.js`),
  import(`https://www.gstatic.com/firebasejs/${v}/firebase-firestore.js`)
 ]);
}
function loginErrorMessage(error){
 const raw=String(error?.code||'auth/unknown'),code=/^auth\/[a-z0-9-]+$/i.test(raw)?raw:'auth/unknown';
 const messages={
  'auth/popup-closed-by-user':['Google 視窗已關閉，但未收到登入結果。請重新登入；也可換一個瀏覽器測試。','The Google window closed before returning a result. Retry or test another browser.'],
  'auth/popup-blocked':['瀏覽器封鎖 Google 登入視窗，請允許此網站的彈出視窗。','The browser blocked the Google sign-in popup. Allow popups for this site.'],
  'auth/network-request-failed':['Google 或 Firebase 網路連線失敗，請切換網路或瀏覽器後重試。','Google or Firebase network request failed. Retry using another network or browser.'],
  'auth/unauthorized-domain':['此網站尚未列入 Firebase Authentication 的授權網域。','This website is not an authorized Firebase Authentication domain.'],
  'auth/web-storage-unsupported':['瀏覽器無法使用登入所需的網站儲存空間；請使用一般瀏覽器視窗重試。','Required browser storage is unavailable. Retry in a normal browser window.'],
  'auth/operation-not-allowed':['Firebase 尚未啟用 Google 登入方式。','Google sign-in is not enabled in Firebase.'],
  'auth/cancelled-popup-request':['前一次登入已取消，請使用最新的 Google 視窗。','Previous sign-in cancelled. Use the latest Google popup.'],
  'auth/account-exists-with-different-credential':['這個電子郵件已使用其他方式註冊，請使用原本的登入方式。','This email is associated with another sign-in method. Use the original provider.'],
  'auth/internal-error':['Google 授權回傳發生錯誤，請重新登入或換瀏覽器測試。','Google authorization could not be completed. Retry or test another browser.']
 };
 const pair=messages[code]||['Google 登入未完成，請重試。','Google sign-in did not complete. Retry.'];
 loginDiagnostic={phase:'error',code};return startupT(pair[0],pair[1])+' ('+code+')';
}
async function startCloud(loadModules=loadFirebaseModules){
 if(!configured){status('Firebase 尚未設定');const link=$('#cloudSetup');if(link)link.hidden=false;return;}
 document.body.classList.add('cloud-guest');
 roleUI();status(guestStatus());
 if(login){login.disabled=true;login.textContent=startupT('正在連線…','Connecting…');}
 const guestGeneration=generation;
 void showGuestCatalog(guestGeneration);
 const reconnect=()=>{
  if(login){login.disabled=false;login.textContent=startupT('重新連線','Reconnect');login.onclick=()=>location.reload();}
 };
 let initialAuth=false,loginAttempt=0,popupTimer=null;
 const watchdog=setTimeout(()=>{
  if(initialAuth)return;
  authPhase='timeout';
  if(!user&&!loginInProgress)status(guestStatus());
  if(!sdk)reconnect();
 },12000);
 try{
  const [{initializeApp},{getAuth,GoogleAuthProvider,signInWithPopup,signOut,onAuthStateChanged},
   {getFirestore,doc,collection,getDocs,getDocsFromServer,getDocFromServer,onSnapshot,writeBatch,setDoc,deleteDoc,runTransaction,query,where,limit}]=await loadModules();
  const app=initializeApp(cfg),auth=getAuth(app),db=getFirestore(app);
  sdk={db,auth,doc,collection,getDocs,getDocsFromServer,getDocFromServer,onSnapshot,writeBatch,setDoc,deleteDoc,runTransaction,query,where,limit};
  authPhase='checking';
  if(!user)status(guestStatus());
  const normalLogin=()=>{if(login){login.disabled=false;login.textContent=startupT('使用 Google 登入','Sign in with Google');}};
  const receiveUser=(u,source)=>{
   initialAuth=true;clearTimeout(watchdog);authPhase='ready';authProblem='';
   if(!u){
    if(!authenticatedUser&&!user){watchPublicSettings(generation);if(sdk&&!shared.size)loadPublicCatalog(generation);roleUI();if(!loginInProgress)status(guestStatus());busy(false);return;}
    void loadSession(null).catch(e=>status('雲端載入失敗：'+errorText(e)));
    return;
   }
   clearTimeout(popupTimer);loginInProgress=false;loginDiagnostic={phase:'authenticated',code:null,source};
   normalLogin();
   // Both the Firebase auth observer and the successful popup result may report
   // the same account. Load it only once; never use mere Google account hints.
   if(authenticatedUser?.uid===u.uid)return;
   status(startupT('Google 已授權，正在載入私人資料…','Google authorized. Loading private data…'));
   void loadSession(u).catch(e=>{status('雲端載入失敗：'+errorText(e));});
  };
  if(login){
   normalLogin();
   login.onclick=async()=>{
    if(loginInProgress)return;
    const attempt=++loginAttempt;
    loginInProgress=true;loginDiagnostic={phase:'popup-pending',code:null};
    login.disabled=true;login.textContent=startupT('等待 Google 授權…','Waiting for Google…');
    status(startupT('正在選擇 Google 帳號，等待授權結果…','Select your Google account and wait for authorization…'));
    clearTimeout(popupTimer);
    popupTimer=setTimeout(()=>{
     if(attempt!==loginAttempt||user)return;
     loginInProgress=false;loginDiagnostic={phase:'popup-timeout',code:'auth/popup-timeout'};
     login.disabled=false;login.textContent=startupT('重試 Google 登入','Retry Google sign-in');
     status(startupT('尚未收到 Google 授權結果（25 秒）。若小視窗已關閉，請重試或換一個瀏覽器。','No Google authorization result after 25 seconds. If the popup closed, retry or try another browser.'));
    },25000);
    try{
     const provider=new GoogleAuthProvider();provider.setCustomParameters({prompt:'select_account'});
     const result=await signInWithPopup(auth,provider);
     if(attempt!==loginAttempt)return;
     // The verified UserCredential is a second authoritative completion path.
     // Firebase can resolve it even if the UI has not processed the auth observer.
     if(result?.user&&(!auth.currentUser||auth.currentUser.uid===result.user.uid))receiveUser(result.user,'popup-result');
     else if(!user){loginDiagnostic={phase:'no-user-result',code:'auth/no-user-result'};status(startupT('Google 登入未回傳 Firebase 使用者，請重試。','Google sign-in returned no Firebase user. Retry.'));}
    }catch(e){
     if(attempt===loginAttempt&&!user)status(loginErrorMessage(e));
    }finally{
     if(attempt===loginAttempt){clearTimeout(popupTimer);loginInProgress=false;normalLogin();}
    }
   };
  }
  if(logout)logout.onclick=async()=>{logout.disabled=true;try{
   if(legacyMigrationRunning||modeSwitching)throw Error('請等待遷移或模式切換完成');
   while(writing)await new Promise(r=>setTimeout(r,100));
   if(pendingShared.size||pendingPersonal.size||pendingRecords.size){if(!await flush())throw Error('尚有未完成寫入，請稍後重試');}
   await signOut(auth);
  }catch(e){status('登出失敗：'+errorText(e));}finally{logout.disabled=false;}};
  const select=$('#cfitModeSelect');if(select)select.onchange=async()=>{try{await setAccountMode(select.value);}catch(e){status(e.message);window.StrengthApp?.notifySyncError?.(e.message);roleUI();}};
  const separate=$('#cfitSeparateCatalog');if(separate)separate.onclick=async()=>{try{const r=await separateOwnerCatalog();if(r)window.StrengthApp?.notifySyncError?.('已歸入私人動作 '+r.total+' 筆');}catch(e){status('分類未完成：'+errorText(e));window.StrengthApp?.notifySyncError?.(e.message);}};
  const repair=$('#cfitPublicRepair');if(repair)repair.onclick=async()=>{try{const r=await repairPublicCatalog();if(r)window.StrengthApp?.notifySyncError?.('公用庫比對完成，補齊 '+r.added+' 筆');}catch(e){status('比對未完成：'+errorText(e));window.StrengthApp?.notifySyncError?.(e.message);}};
  const muscleAuditBtn=$('#cfitMuscleAudit');if(muscleAuditBtn)muscleAuditBtn.onclick=async()=>{try{const r=await migratePublicMuscleAudit();if(r)window.StrengthApp?.notifySyncError?.('肌肉部位修正完成，更新 '+r.updated+' 筆');}catch(e){status('肌肉部位修正未完成：'+errorText(e));window.StrengthApp?.notifySyncError?.(e.message);}};
  const archived=$('#cfitOldPreviewExport');if(archived)archived.onclick=exportOldPreviews;
  const admDupBtn=$('#cfitAdminDupMigrate');if(admDupBtn)admDupBtn.onclick=async()=>{try{await adminDup16Run();}catch(e){status('16 個重複自新增遷移未完成：'+errorText(e));window.StrengthApp?.notifySyncError?.(e.message);}};
  const personalLibBtn=$('#cfitPersonalLibrary');if(personalLibBtn)personalLibBtn.onclick=async()=>{try{await personalLibraryRun();}catch(e){status('整理個人動作庫未完成：'+errorText(e));window.StrengthApp?.notifySyncError?.(e.message);}};
  const legacyCheckBtn=$('#cfitLegacyCheck');if(legacyCheckBtn)legacyCheckBtn.onclick=async()=>{try{await legacyCleanupAdmin();}catch(e){status('檢查隱藏舊動作未完成：'+errorText(e));window.StrengthApp?.notifySyncError?.(e.message);}};
  const legacyRunBtn=$('#cfitLegacyMigrate');if(legacyRunBtn)legacyRunBtn.onclick=async()=>{try{const r=await legacyCleanupMemberRun();if(r?.done)window.StrengthApp?.notifySyncError?.('舊動作整理完成，紀錄已保留');}catch(e){status('舊動作整理未完成：'+errorText(e));window.StrengthApp?.notifySyncError?.(e.message);}};
  const memberShareBtn=$('#cfitMemberShare');if(memberShareBtn)memberShareBtn.onclick=async()=>{try{const r=await publishMemberShared();if(r)window.StrengthApp?.notifySyncError?.('已同步 '+r.published+' 個自新增動作給指定會員');}catch(e){status('同步給會員未完成：'+errorText(e));window.StrengthApp?.notifySyncError?.(e.message);}};
  onAuthStateChanged(auth,u=>receiveUser(u,'auth-observer'),e=>{
   initialAuth=true;clearTimeout(watchdog);authPhase='failed';authProblem=loginErrorMessage(e);
   if(!user){status(authProblem);if(login){login.disabled=false;}}
   else status('登入狀態異常：'+authProblem);
  });
 }catch(e){
  clearTimeout(watchdog);authPhase='failed';authProblem=loginErrorMessage(e);
  if(!user){status(guestStatus());reconnect();}
  console.error('Firebase 載入失敗',e?.code||e?.name||'unknown');
 }
}
void startCloud();
try{new MutationObserver(()=>renderPublicUpdateCard()).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});}catch{}
renderPublicUpdateCard();
