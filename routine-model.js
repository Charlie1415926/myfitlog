/* CFitLog: workout templates, never training records. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.CFitRoutineModel=api;
})(typeof window!=='undefined'?window:globalThis,function(){
  'use strict';
  const copy=x=>JSON.parse(JSON.stringify(x));
  const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(x);
  const modes=['reps','range','time'],types=['working','warmup','drop'],sides=['normal','right','left'];
  const restOptions=[0,15,30,45,60,90,120,150,180,240,300];
  const fail=message=>{throw Error(message);};
  const str=(x,n)=>typeof x==='string'&&x.length<=n?x:fail('課表文字格式錯誤');
  function num(v,min,max,int=false){
    if(v===null||v===''||v===undefined)return null;
    if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max||int&&!Number.isInteger(v))fail('課表數值不正確');
    return v;
  }
  function normalize(plan,{strict=false}={}){
    if(!plan||!validId(plan.id))fail('課表 ID 不正確');
    const title=str(plan.title,80).trim();
    if(strict&&!title)fail('請輸入課表標題');
    if(!Array.isArray(plan.items)||plan.items.length>80)fail('課表最多 80 個動作');
    if(strict&&!plan.items.length)fail('請至少加入一個動作');
    const ids=new Set();
    const items=plan.items.map(item=>{
      if(!item||!validId(item.id)||ids.has(item.id)||!validId(item.exerciseId))fail('動作 ID 格式錯誤');
      ids.add(item.id);
      if(!Array.isArray(item.sets)||!item.sets.length||item.sets.length>50)fail('每個動作須有 1 至 50 組');
      if(!modes.includes(item.mode)||!Number.isInteger(item.restSeconds)||item.restSeconds<0||item.restSeconds>3600)fail('組數模式或休息時間不正確');
      const setIds=new Set();
      const sets=item.sets.map(set=>{
        if(!set||!validId(set.id)||setIds.has(set.id))fail('組別格式錯誤');
        const type=types.includes(set.type)?set.type:'working',side=sides.includes(set.side)?set.side:'normal';
        setIds.add(set.id);
        const kg=num(set.kg,0,2000),reps=item.mode==='time'?null:num(set.reps,1,999,true);
        const repsMax=item.mode==='range'?num(set.repsMax,1,999,true):null;
        const seconds=item.mode==='time'?num(set.seconds,1,7200,true):null;
        if(repsMax!==null&&reps!==null&&repsMax<reps)fail('次數上限不得小於下限');
        return {id:set.id,type,side,kg,reps,repsMax,seconds};
      });
      return {id:item.id,exerciseId:item.exerciseId,nameSnapshot:str(item.nameSnapshot,240),note:str(item.note,500),restSeconds:item.restSeconds,mode:item.mode,sets};
    });
    return {id:plan.id,title,items,revision:str(plan.revision||'',100),createdAt:str(plan.createdAt||'',40),updatedAt:str(plan.updatedAt||'',40)};
  }
  function read(data){
    if(data==null)return [];
    if(data.version!==1||!Array.isArray(data.plans))fail('課表資料格式未支援；已停止寫入以保護資料');
    const ids=new Set();
    return data.plans.map(p=>{const row=normalize(p,{strict:true});if(ids.has(row.id)||!row.revision)fail('課表資料重複或版本缺失');ids.add(row.id);return row;});
  }
  function apply(stored,operation,{limit=5,now=new Date().toISOString()}={}){
    const plans=read(stored);
    if(!operation||!validId(operation.id))fail('課表操作不正確');
    const i=plans.findIndex(p=>p.id===operation.id),existing=i<0?null:plans[i];
    if(operation.expectedRevision!==(existing?.revision??null))fail('這份課表已在其他裝置變更，請返回清單重新開啟');
    if(operation.type==='delete'){
      if(!existing)fail('課表已不存在');
      plans.splice(i,1);
    }else if(operation.type==='save'){
      if(!existing&&plans.length>=limit)fail('最多建立 '+limit+' 個課表');
      if(!operation.plan||operation.plan.id!==operation.id||!validId(operation.revision))fail('課表寫入格式錯誤');
      const plan=normalize({...operation.plan,revision:operation.revision,createdAt:existing?.createdAt||now,updatedAt:now},{strict:true});
      if(existing)plans[i]=plan;else plans.unshift(plan);
    }else fail('未知課表操作');
    return {version:1,plans};
  }
  function summary(plan,byId){
    const muscles=new Map(),secondary=new Set();
    let sets=0,unavailable=0;
    for(const item of plan.items||[]){
      sets+=item.sets.length;
      const e=byId.get(item.exerciseId);
      if(!e){unavailable++;continue;}
      for(const m of new Set(e.primaryMuscles||[]))muscles.set(m,(muscles.get(m)||0)+item.sets.length);
      for(const m of e.secondaryMuscles||[])secondary.add(m);
    }
    return {exercises:plan.items.length,sets,muscles:[...muscles].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])),secondary:[...secondary].filter(m=>!muscles.has(m)),unavailable};
  }
  return Object.freeze({copy,validId,modes,types,sides,restOptions,normalize,read,apply,summary});
});
