/* CFitLog active training: deterministic set IDs, existing history schema. */
(function(root,factory){
 const api=factory(typeof module==='object'&&module.exports?require('./routine-model.js'):root.CFitRoutineModel);
 if(typeof module==='object'&&module.exports)module.exports=api;else root.CFitWorkoutSession=api;
})(typeof window!=='undefined'?window:globalThis,function(M){
 'use strict';
 const MAX_SETS=300, fail=m=>{throw Error(m);}, copy=M.copy;
 const iso=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
 const sid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
 function steps(plan){
  return plan.items.flatMap((item,i)=>item.sets.map((set,j)=>({exerciseId:item.exerciseId,name:item.nameSnapshot,note:item.note,mode:item.mode,restSeconds:item.restSeconds,exerciseNumber:i+1,setNumber:j+1,setCount:item.sets.length,...set})));
 }
 function actual(v,step){
  if(!v||typeof v!=='object')fail('請輸入實際訓練數值');
  const {kg,count,rpe}=v;
  if(kg!==null&&(!Number.isFinite(kg)||kg<0||kg>2000))fail('重量須為 0～2000 kg，徒手可留空');
  if(!Number.isInteger(count)||count<1||count>(step.mode==='time'?7200:999))fail('請輸入有效的正整數'+(step.mode==='time'?'秒數':'次數'));
  if(rpe!==null&&(!Number.isInteger(rpe)||rpe<1||rpe>10))fail('RPE 須為 1～10');
  return {kg,count,rpe};
 }
 function read(data){
  if(data==null)return null;
  // A stale session whose plan snapshot has no exercises (or no title) holds no
  // sets and no results worth protecting; treat it as no session instead of
  // blocking every routine's start button with a validation error.
  if(data.plan&&Array.isArray(data.plan.items)&&(!data.plan.items.length||!String(data.plan.title||'').trim()))return null;
  if(data.version!==1||!sid(data.id)||!iso(data.startedAt)||!iso(data.updatedAt)||!['active','finished'].includes(data.status)||!Array.isArray(data.results))fail('訓練進度格式異常，已停止寫入');
  const plan=M.normalize(data.plan,{strict:true}),all=steps(plan);
  if(!plan.revision||all.length>MAX_SETS||data.results.length>all.length||data.status==='active'&&data.results.length===all.length)fail('訓練進度格式異常，已停止寫入');
  const results=data.results.map((r,i)=>{
   if(!r||r.index!==i||!iso(r.at)||!['complete','skip'].includes(r.state))fail('訓練組別格式異常，已停止寫入');
   return r.state==='complete'?{index:i,state:r.state,at:r.at,actual:actual(r.actual,all[i])}:{index:i,state:r.state,at:r.at};
  });
  if(data.status==='finished'&&!iso(data.finishedAt)||data.status==='active'&&data.finishedAt!==null)fail('訓練結束時間格式異常，已停止寫入');
  return {version:1,id:data.id,plan,startedAt:data.startedAt,updatedAt:data.updatedAt,status:data.status,finishedAt:data.finishedAt,results};
 }
 function record(session,index,result){
  const step=steps(session.plan)[index],a=result.actual;
  const p=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(result.at));
  const part=k=>p.find(x=>x.type===k).value,unit=step.mode==='time'?'seconds':'reps';
  return {id:'rt-'+session.id+'-'+index,sessionId:session.id,source:'plan',date:part('year')+'-'+part('month')+'-'+part('day'),time:part('hour')+':'+part('minute'),createdAt:result.at,
   content:[...(a.kg?[a.kg+' kg']:[]),a.count+(unit==='seconds'?' 秒':' 下'),'1 組'+(step.side==='right'?'（右側）':step.side==='left'?'（左側）':'')].join(' × '),
   workout:{side:step.side||'normal',unit,blocks:[{weightKg:a.kg??0,reps:a.count,sets:1,...(a.kg===0?{weightEntered:true}:{})}]},...(a.rpe===null?{}:{rpe:a.rpe})};
 }
 function apply(stored,op,{plan=null,now=new Date().toISOString()}={}){
  let s=read(stored);if(!op||!sid(op.sessionId)||!iso(now))fail('訓練操作不正確');
  if(op.type==='start'){
   if(s?.id===op.sessionId)return {session:s,changed:false};
   if(s?.status==='active')fail('已有進行中的訓練，請先繼續或結束');
   const p=M.normalize(plan,{strict:true});if(!p.revision||steps(p).length>MAX_SETS)fail('每次訓練最多 '+MAX_SETS+' 組');
   return {session:{version:1,id:op.sessionId,plan:p,startedAt:now,updatedAt:now,status:'active',finishedAt:null,results:[]},changed:true};
  }
  if(!s||s.id!==op.sessionId)fail('訓練已在其他裝置變更，請重新開啟');
  const all=steps(s.plan);
  if(op.type==='complete'||op.type==='skip'){
   const i=op.index;
   if(!Number.isInteger(i)||i<0||i>=all.length)fail('組別不正確');
   const a=op.type==='complete'?actual(op.actual,all[i]):null;
   if(i<s.results.length){
    const old=s.results[i];
    if(old.state!==op.type||a&&JSON.stringify(a)!==JSON.stringify(old.actual))fail('這組已在其他裝置記錄，未覆蓋原紀錄');
    return {session:s,changed:false};
   }
   if(s.status!=='active'||i!==s.results.length)fail('訓練進度已變更，請重新確認');
   const result={index:i,state:op.type,at:now,...(a?{actual:a}:{})};
   s.results.push(result);s.updatedAt=now;
   if(s.results.length===all.length){s.status='finished';s.finishedAt=now;}
   return {session:s,changed:true,...(a?{exerciseId:all[i].exerciseId,record:record(s,i,result)}:{})};
  }
  if(op.type==='finish'){
   if(s.status==='finished')return {session:s,changed:false};
   if(op.expectedCount!==s.results.length)fail('訓練進度已變更，請重新確認');
   s.status='finished';s.finishedAt=now;s.updatedAt=now;return {session:s,changed:true};
  }
  fail('未知訓練操作');
 }
 function append(history,row){
  if(!Array.isArray(history))fail('訓練紀錄格式異常，已停止寫入');
  const ids=new Set();
  for(const h of history){if(!h||h.id==null||!String(h.id)||ids.has(String(h.id)))fail('訓練紀錄 ID 異常，已停止寫入');ids.add(String(h.id));}
  if(ids.has(String(row.id)))fail('訓練紀錄 ID 已存在，未覆蓋原紀錄');
  return [...history,row];
 }
 function restUntil(s){if(!s||s.status!=='active')return 0;const r=s.results.at(-1);return r?.state==='complete'?Date.parse(r.at)+steps(s.plan)[r.index].restSeconds*1000:0;}
 return Object.freeze({MAX_SETS,read,steps,actual,apply,append,restUntil});
});
