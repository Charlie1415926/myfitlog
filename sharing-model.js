/* CFitLog per-item sharing (viewer-only): pure logic, no Firebase/DOM.
 * Shared lists/routines/library are published by the owner to sharedItems;
 * recipients are viewers and copy into their own quota to modify. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.CFitSharingModel=api;
})(typeof window!=='undefined'?window:globalThis,function(){
  'use strict';
  const copy=x=>JSON.parse(JSON.stringify(x));
  const normEmail=v=>String(v||'').trim().toLowerCase();
  const emailOk=v=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normEmail(v));
  function validateShareEmail(email,selfEmail){
    const e=normEmail(email);
    if(!emailOk(e))return {ok:false,error:'email-format'};
    if(e===normEmail(selfEmail))return {ok:false,error:'self'};
    return {ok:true,email:e};
  }
  // Accepted-shared allowance (guideline 2.2); own quotas are separate.
  function allowanceFor(mode){
    if(mode==='vvip'||mode==='admin')return {routines:Infinity,lists:Infinity,exercises:Infinity};
    if(mode==='vip')return {routines:10,lists:10,exercises:50};
    return {routines:2,lists:2,exercises:10};
  }
  function publisherCapFor(mode){
    if(mode==='vvip'||mode==='admin')return Infinity;
    if(mode==='vip')return 10;
    return 2;
  }
  const KEEP=['id','name','nameEn','description','descriptionEn','primaryMuscles','secondaryMuscles',
    'primaryManual','secondaryManual','large','detail','primary','secondary','equipments','equipment',
    'imageStartUrl','imageEndUrl','imageFrames','videoUrl','localizedText','externalSource','_cfitPersonalCopy','thumbnailUrl'];
  function stripDefinition(e){
    const out={};
    for(const k of KEEP)if(e&&Object.hasOwn(e,k)&&e[k]!==undefined)out[k]=copy(e[k]);
    out.id=String(e.id);
    return out;
  }
  const isPublicId=id=>String(id).startsWith('pub-');
  function bundledExercises(ids,catalog){
    const out=[],seen=new Set();
    for(const id of ids||[]){
      const key=String(id);
      if(seen.has(key)||isPublicId(key))continue;
      seen.add(key);
      const e=catalog.get(key);
      if(e&&!e._cfitMissingDefinition)out.push(stripDefinition(e));
    }
    return out;
  }
  function itemExerciseIds(item){
    if(item.type==='routine')return (item.payload?.plan?.items||[]).map(x=>String(x.exerciseId));
    return (item.payload?.exerciseIds||[]).map(String);
  }
  // Whole-item accept check against the shared-in allowance.
  function acceptCheck(item,acceptedItems,mode){
    const allow=allowanceFor(mode);
    const accepted=acceptedItems.filter(x=>x.id!==item.id);
    const countType=t=>accepted.filter(x=>t==='lists'?(x.type==='list'||x.type==='library'):x.type==='routine').length;
    const haveExercises=new Set(accepted.flatMap(x=>(x.exercises||[]).map(e=>String(e.id))));
    const needExercises=(item.exercises||[]).map(e=>String(e.id)).filter(id=>!haveExercises.has(id)).length;
    const bucket=item.type==='routine'?'routines':'lists';
    const checks=[
      {kind:bucket,need:1,remaining:allow[bucket]-countType(bucket)},
      {kind:'exercises',need:needExercises,remaining:allow.exercises-haveExercises.size},
    ].map(c=>({...c,shortfall:Math.max(0,c.need-c.remaining)}));
    return {ok:checks.every(c=>c.shortfall===0),checks};
  }
  function uniqueName(base,taken,suffix){
    const norm=s=>String(s||'').trim().toLowerCase();
    if(!taken.has(norm(base)))return base;
    let n=1,name;
    do{const s=suffix(n);name=base.slice(0,Math.max(1,80-s.length))+s;n++;}while(taken.has(norm(name)));
    return name;
  }
  // Plan copying a shared item (or single exercise) into the recipient's own
  // library/lists/routines. ctx: {ownIds:Set,ownNames:Set(normalized),
  // counts:{exercises,lists,routines},limits:{...},newId:fn,suffix:fn}
  function copyPlan(item,ctx,onlyExerciseId=null){
    const bundled=new Map((item.exercises||[]).map(e=>[String(e.id),e]));
    const wanted=onlyExerciseId?[String(onlyExerciseId)]:itemExerciseIds(item);
    const idMap={},toCopy=[],taken=new Set(ctx.ownNames);
    for(const id of [...new Set(wanted)]){
      if(isPublicId(id)||ctx.ownIds.has(id)){idMap[id]=id;continue;}
      const def=bundled.get(id);
      if(!def){idMap[id]=id;continue;}
      const newId=ctx.newId('custom');
      // Fedb personal copies store the English name; the Chinese name lives
      // in localizedText. The copy must carry the Chinese name as its name.
      const zhName=def.localizedText?.['zh-Hant']?.name||def.localizedText?.zh?.name||'';
      const baseName=String(zhName||def.name||id);
      const name=uniqueName(baseName,taken,ctx.suffix);
      taken.add(name.trim().toLowerCase());
      const row={...copy(def),id:newId,name,_cfitPersonalCopy:true};
      if(zhName&&def.name&&def.name!==zhName&&!row.nameEn)row.nameEn=def.name;
      delete row._cfitShared;delete row._cfitSharedFrom;
      toCopy.push({fromId:id,newId,definition:row});
      idMap[id]=newId;
    }
    const need={
      exercises:toCopy.length,
      lists:!onlyExerciseId&&item.type!=='routine'?1:0,
      routines:!onlyExerciseId&&item.type==='routine'?1:0,
    };
    const checks=Object.keys(need).map(kind=>({
      kind,need:need[kind],
      remaining:ctx.limits[kind]-ctx.counts[kind],
      shortfall:Math.max(0,need[kind]-(ctx.limits[kind]-ctx.counts[kind])),
    }));
    return {ok:checks.every(c=>c.shortfall===0),checks,toCopy,idMap};
  }
  function sharedDocId(ownerUid,type,sourceKey){
    return ('share-'+ownerUid+'-'+type+'-'+sourceKey).replace(/[^A-Za-z0-9_-]/g,'-').slice(0,180);
  }
  function buildSharedDoc({type,sourceKey,title,icon,payload,exercises,owner,memberEmails,revision,now}){
    return {type,sourceKey:String(sourceKey),title:String(title||'').slice(0,80),icon:icon||'brand',
      ownerUid:owner.uid,ownerEmail:normEmail(owner.email),ownerName:String(owner.name||'').slice(0,80),
      memberEmails:[...new Set((memberEmails||[]).map(normEmail).filter(emailOk))],
      payload:copy(payload),exercises:copy(exercises||[]),
      revision:revision||1,updatedAt:now};
  }
  // Old one-way memberShared rows hidden once the live library share covers them.
  function visibleMemberSharedIds(memberSharedIds,acceptedLibraryExerciseIds){
    const covered=new Set(acceptedLibraryExerciseIds||[]);
    return (memberSharedIds||[]).filter(id=>!covered.has(String(id)));
  }
  return Object.freeze({copy,normEmail,emailOk,validateShareEmail,allowanceFor,publisherCapFor,
    stripDefinition,isPublicId,bundledExercises,itemExerciseIds,acceptCheck,uniqueName,copyPlan,
    sharedDocId,buildSharedDoc,visibleMemberSharedIds});
});
