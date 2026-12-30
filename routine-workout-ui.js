/* Active workout view: independent of the template editor. */
(function(){
 'use strict';
 const W=window.CFitWorkoutSession,root=document.getElementById('cfitRoutineRoot');
 if(!W||!root)return;
 const t=(zh,en)=>document.documentElement.lang==='en'?en:zh,cloud=()=>window.CloudTraining;
 const e=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const button=(action,label,cls='',extra='')=>'<button type="button" class="rt-btn wk-btn '+cls+'" data-wk-action="'+action+'" '+extra+'>'+e(label)+'</button>';
 const get=()=>cloud()?.getWorkoutSession?.(),current=()=>document.documentElement.dataset.cfitPage==='routines';
 let opened=false,exit=null,epoch=0,busy=false,error='',input=null,stepKey='',signature='',job=null,dismissedRest='';
 const newId=()=>crypto.randomUUID?.()||'wk-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
 function stop(){clearInterval(job);job=null;}
 function reset(){epoch++;opened=false;exit=null;busy=false;error='';input=null;stepKey='';signature='';dismissedRest='';stop();}
 function pause(){stop();}
 function open(onExit){opened=true;exit=onExit;signature='';render(true);}
 function close(){if(busy)return;opened=false;stop();signature='';exit?.();}
 function state(){const s=get(),all=s?W.steps(s.plan):[];return {s,all,step:s?.status==='active'?all[s.results.length]:null};}
 function values(s,step){
  const k=s.id+':'+s.results.length;
  if(stepKey!==k){stepKey=k;input={kg:step.kg===null?'':String(step.kg),count:String((step.mode==='time'?step.seconds:step.reps)??''),rpe:null};}
  return input;
 }
 function goal(step){
  const g=[];
  if(step.kg!==null)g.push(step.kg+' kg');
  if(step.mode==='time'&&step.seconds!==null)g.push(step.seconds+' '+t('秒','sec'));
  if(step.mode!=='time'&&step.reps!==null)g.push(step.reps+(step.repsMax!==null&&step.repsMax!==step.reps?'–'+step.repsMax:'')+' '+t('次','reps'));
  return g.length?g.join(' · '):t('依實際訓練填寫','Enter actual performance');
 }
 const kind=step=>step.side==='right'?t('右側','Right'):step.side==='left'?t('左側','Left'):'';
 const sideBadge=step=>kind(step)?'<span class="wk-set-type">'+e(kind(step))+'</span>':'';
 function paintRest(){
  const box=root.querySelector('[data-wk-rest]'),s=get();
  if(!box||!s)return;
  const until=W.restUntil(s),key=s.id+':'+s.results.length,seconds=Math.max(0,Math.ceil((until-Date.now())/1000));
  box.hidden=!seconds||dismissedRest===key;
  if(!box.hidden)box.querySelector('[data-wk-clock]').textContent=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  if(box.hidden)stop();
 }
 function progress(s,all){
  const done=s.results.filter(r=>r.state==='complete').length,skip=s.results.length-done;
  return '<div class="wk-progress"><div><strong>'+done+' / '+all.length+' '+t('組完成','sets completed')+'</strong><small class="muted">'+(skip?' · '+skip+' '+t('跳過','skipped'):'')+'</small></div><progress aria-label="'+t('訓練進度','Workout progress')+'" value="'+s.results.length+'" max="'+all.length+'"></progress></div>';
 }
 function results(s,all){
  if(!s.results.length)return '';
  return '<details class="rt-card wk-results"><summary>'+t('已記錄及跳過的組別','Completed & skipped sets')+' ('+s.results.length+')</summary>'+s.results.map(r=>{
   const st=all[r.index],a=r.actual;return '<div class="wk-result"><div><strong data-cfit-user-text>'+e(st.name)+'</strong><small>'+t('第','Set ')+' '+st.setNumber+' '+t('組','')+'</small></div><span>'+e(a?(a.kg===null?'':a.kg+' kg · ')+a.count+' '+(st.mode==='time'?t('秒','sec'):t('次','reps'))+(a.rpe===null?'':' · RPE '+a.rpe):t('已跳過','Skipped'))+'</span></div>';
  }).join('')+'</details>';
 }
 function render(force=false){
  if(!opened||!current())return;
  const {s,all,step}=state(),sig=JSON.stringify([s?.id,s?.status,s?.results,s?.updatedAt,cloud()?.workoutSessionReady,cloud()?.workoutSessionError,document.documentElement.lang,busy,error]);
  if(!force&&signature===sig&&root.querySelector('.wk-view'))return;
  const detailsOpen=root.querySelector('.wk-results')?.open;signature=sig;stop();
  if(!cloud()?.workoutSessionReady||!s){root.innerHTML='<div class="rt-card wk-view">'+button('back','← '+t('返回課表','Routines'))+'<p class="rt-warning">'+e(cloud()?.workoutSessionError||t('等待訓練進度同步…','Waiting for training sync…'))+'</p></div>';return;}
  const title='<div class="rt-card wk-header-box"><div class="rt-heading"><div><h2 data-cfit-user-text>'+e(s.plan.title)+'</h2><small class="muted">'+t('開始於','Started ')+' '+e(new Date(s.startedAt).toLocaleString(document.documentElement.lang==='en'?'en-GB':'zh-TW',{timeZone:'Asia/Taipei',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}))+'</small></div>'+button('back',t('暫停／返回','Pause / back'))+'</div>'+progress(s,all)+'</div>';
  const notice='<div class="rt-warning" role="alert" data-wk-error '+(error?'':'hidden')+'>'+e(error)+'</div>';
  if(!step){
   root.innerHTML='<div class="wk-view">'+title+'<div class="rt-card wk-finished"><h3>'+t('訓練已結束','Workout finished')+'</h3><p>'+t('已完成的每組已個別儲存至訓練紀錄，未完成的組別不會新增紀錄。','Completed sets were saved to training history. Unfinished sets did not create records.')+'</p>'+button('history',t('查看訓練紀錄','View history'),'primary')+button('back',t('返回課表','Back to routines'))+'</div>'+notice+results(s,all)+'</div>';
  }else{
   const a=values(s,step),numBox=(key,label,value,max,delta,placeholder)=>'<label class="wk-field"><span>'+e(label)+'</span><div class="wk-stepper">'+button('adjust','−','','aria-label="'+e(label+' −')+'" data-field="'+key+'" data-delta="-'+delta+'"')+'<input class="rt-input" type="number" inputmode="'+(key==='kg'?'decimal':'numeric')+'" min="'+(key==='kg'?0:1)+'" max="'+max+'" step="'+(key==='kg'?'any':'1')+'" data-wk-field="'+key+'" aria-label="'+e(label)+'" value="'+e(value)+'" placeholder="'+e(placeholder)+'">'+button('adjust','+','','aria-label="'+e(label+' +')+'" data-field="'+key+'" data-delta="'+delta+'"')+'</div></label>';
   const enabled=(window.StrengthApp?.getExercises?.()||[]).some(x=>String(x.id)===step.exerciseId),isLastSet=step.setNumber===step.setCount;if(!isLastSet)a.rpe=null;
   root.innerHTML='<div class="wk-view">'+title+'<div class="wk-rest rt-card" data-wk-rest hidden><div><span>'+t('休息計時','Rest timer')+'</span><strong data-wk-clock></strong></div>'+button('dismiss-rest',t('略過休息','Skip rest'))+'</div><article class="rt-card wk-current"><div class="wk-current-top"><small>'+t('動作','Exercise')+' '+step.exerciseNumber+' / '+s.plan.items.length+' · '+t('第','Set')+' '+step.setNumber+' / '+step.setCount+' '+t('組','')+'</small></div><div class="wk-name-row"><h3 data-cfit-user-text>'+e(step.name)+'</h3>'+sideBadge(step)+'</div><p class="wk-goal">'+t('課表目標','Target')+'：'+e(goal(step))+'</p>'+(step.note?'<p class="wk-note" data-cfit-user-text>'+e(step.note)+'</p>':'')+(!enabled?'<p class="rt-warning">'+t('此動作目前無法使用，可跳過但不會變更歷史紀錄。','Exercise unavailable; skip without changing history.')+'</p>':'')+
    '<div class="wk-fields">'+numBox('kg',t('實際重量 (kg)','Actual weight (kg)'),a.kg,2000,2.5,t('徒手可留空','Optional'))+numBox('count',step.mode==='time'?t('實際秒數','Actual seconds'):t('實際次數','Actual reps'),a.count,step.mode==='time'?7200:999,1,'—')+'</div>'+(isLastSet?'<div class="wk-rpe"><div><strong>'+t('本動作 RPE','Exercise RPE')+'</strong><small class="muted"> '+t('（最後一組，選填）','(last set, optional)')+'</small></div><div class="wk-rpe-grid">'+Array.from({length:10},(_,i)=>button('rpe',String(i+1),'','aria-pressed="'+(a.rpe===i+1)+'" data-rpe="'+(i+1)+'"')).join('')+'</div><div class="wk-scale"><span>'+t('輕鬆','Easy')+'</span><span>'+t('極限','Maximum')+'</span></div></div>':'')+notice+'<div class="wk-main-action">'+button('complete',busy?t('儲存中…','Saving…'):t('✓ 完成本組','✓ Complete set'),'primary',enabled?'':'disabled')+'</div><div class="wk-secondary">'+button('skip',t('跳過本組','Skip set'))+button('finish',t('結束訓練','End workout'),'remove')+'</div></article>'+
    (all[s.results.length+1]?'<div class="rt-card wk-next"><small class="muted">'+t('下一組','Next set')+'</small><div class="wk-name-row"><strong data-cfit-user-text>'+e(all[s.results.length+1].name)+'</strong>'+sideBadge(all[s.results.length+1])+'</div><span>'+e(goal(all[s.results.length+1]))+'</span></div>':'')+results(s,all)+'</div>';
  }
  if(detailsOpen&&root.querySelector('.wk-results'))root.querySelector('.wk-results').open=true;
  if(busy)root.querySelectorAll('.wk-view button,.wk-view input').forEach(n=>n.disabled=true);
  if(step){job=setInterval(paintRest,250);paintRest();}
 }
 function showError(err){error=err?.message||String(err);const n=root.querySelector('[data-wk-error]');if(n){n.hidden=false;n.textContent=error;}else render(true);}
 function clearError(){error='';const n=root.querySelector('[data-wk-error]');if(n){n.hidden=true;n.textContent='';}}
 async function operate(op){
  if(busy)return;
  const run=epoch;busy=true;clearError();render(true);
  try{await cloud().mutateWorkoutSession(op);if(run!==epoch)return;error='';}
  catch(err){if(run===epoch)showError(err);}
  finally{if(run===epoch){busy=false;render(true);}}
 }
 async function start(plan,onExit,extra={}){
  if(busy)return;
  const cur=get();
  if(cur?.status==='active'&&cur.plan?.id===plan.id){open(onExit);return;}
  const run=epoch;busy=true;
  try{
   if(cur?.status==='active'){
    if(!confirm(t('已有進行中的訓練「'+cur.plan.title+'」，結束它並開始「'+plan.title+'」？已完成組別保留。','A workout "'+cur.plan.title+'" is in progress. End it and start "'+plan.title+'"? Completed sets are kept.')))return;
    await cloud().mutateWorkoutSession({type:'finish',sessionId:cur.id,expectedCount:cur.results.length});if(run!==epoch)return;
   }
   await cloud().mutateWorkoutSession({type:'start',sessionId:newId(),planId:plan.id,revision:plan.revision,...extra});if(run!==epoch)return;busy=false;error='';open(onExit);}
  finally{if(run===epoch)busy=false;}
 }
 root.addEventListener('input',ev=>{
  if(!opened||busy||!input)return;
  const key=ev.target.dataset.wkField;if(key==='kg'||key==='count'){input[key]=ev.target.value;clearError();}
 });
 root.addEventListener('click',ev=>{
  const b=ev.target.closest('[data-wk-action]');if(!opened||!b||busy)return;
  const action=b.dataset.wkAction,{s,step}=state();
  if(action==='back'){close();return;}
  if(action==='history'){close();showPage('history');return;}
  if(!s||!step||!input)return;
  if(action==='adjust'){
   const key=b.dataset.field,delta=Number(b.dataset.delta),min=key==='kg'?0:1,max=key==='kg'?2000:step.mode==='time'?7200:999;
   const base=input[key]===''?0:Number(input[key]);input[key]=String(Math.min(max,Math.max(min,Math.round((base+delta)*1000)/1000)));
   root.querySelector('[data-wk-field="'+key+'"]').value=input[key];clearError();return;
  }
  if(action==='rpe'){
   const value=Number(b.dataset.rpe);input.rpe=input.rpe===value?null:value;
   root.querySelectorAll('[data-wk-action=rpe]').forEach(n=>n.setAttribute('aria-pressed',String(Number(n.dataset.rpe)===input.rpe)));clearError();return;
  }
  if(action==='dismiss-rest'){dismissedRest=s.id+':'+s.results.length;paintRest();return;}
  const op={type:action,sessionId:s.id,index:s.results.length};
  if(action==='complete'){
   try{op.actual=W.actual({kg:input.kg===''?null:Number(input.kg),count:input.count===''?null:Number(input.count),rpe:input.rpe},step);}catch(err){showError(err);return;}
   if(!((window.StrengthApp?.getExercises?.()||[]).some(x=>String(x.id)===step.exerciseId)))return showError(Error(t('動作已不在目前動作庫','Exercise unavailable')));
  }else if(action==='skip'){
   if(!confirm(t('跳過本組？不會新增訓練紀錄。','Skip this set without saving a record?')))return;
  }else if(action==='finish'){
   if(!confirm(t('結束本次訓練？已完成組別保留，剩餘組別不會新增紀錄。','End workout? Completed sets are kept; unfinished sets are not logged.')))return;
   op.expectedCount=s.results.length;
  }else return;
  if(action==='complete'||action==='skip'||action==='finish')void operate(op);
 });

 // Global floating in-progress banner: fixed overlay, does not affect layout.
 const banner=document.createElement('div');banner.id='cfitWkBanner';banner.hidden=true;
 banner.innerHTML='<span data-bn-text></span><button type="button" data-bn="resume"></button><button type="button" data-bn="end"></button>';
 const bnStyle=document.createElement('style');bnStyle.textContent='#cfitWkBanner{position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:99999;display:flex;align-items:center;gap:8px;max-width:min(92vw,560px);padding:6px 10px;border-radius:999px;border:1px solid rgba(255,145,56,.55);background:rgba(255,255,255,calc(.18 + var(--cfit-bg-overlay,.35)*.75));backdrop-filter:blur(18px) saturate(140%);-webkit-backdrop-filter:blur(18px) saturate(140%);box-shadow:0 8px 28px rgba(0,0,0,.18);font-size:13px;white-space:nowrap}html[data-theme=dark] #cfitWkBanner{background:rgba(0,0,0,calc(.18 + var(--cfit-bg-overlay,.35)*.75));color:#fff}#cfitWkBanner[hidden]{display:none}#cfitWkBanner [data-bn-text]{overflow:hidden;text-overflow:ellipsis;font-weight:600}#cfitWkBanner button{border:1px solid rgba(255,121,0,.85);border-radius:999px;padding:5px 12px;font-weight:800;cursor:pointer;background:rgba(255,255,255,.35);backdrop-filter:blur(18px);color:#7a3200}html[data-theme=dark] #cfitWkBanner button{background:rgba(0,0,0,.35);color:#ffb36e}@media(max-width:560px){#cfitWkBanner{font-size:12px;gap:6px;padding:5px 8px}}';
 document.head.appendChild(bnStyle);document.body.appendChild(banner);
 let bnSig='';
 function paintBanner(){
  const s=get(),show=s?.status==='active'&&!(opened&&current());
  if(!show){banner.hidden=true;bnSig='';return;}
  const all=W.steps(s.plan),done=s.results.filter(r=>r.state==='complete').length;
  const until=W.restUntil(s),restKey=s.id+':'+s.results.length,restSec=until&&dismissedRest!==restKey?Math.max(0,Math.ceil((until-Date.now())/1000)):0;const sig=s.id+':'+done+':'+all.length+':'+restSec+':'+document.documentElement.lang;
  banner.hidden=false;
  if(sig===bnSig)return;bnSig=sig;
  banner.querySelector('[data-bn-text]').textContent='▶ '+s.plan.title+' · '+done+'/'+all.length+' '+t('組','sets')+(restSec>0?' · ⏱ '+t('休息','Rest')+' '+Math.floor(restSec/60)+':'+String(restSec%60).padStart(2,'0'):'');
  banner.querySelector('[data-bn=resume]').textContent=t('繼續','Resume');
  banner.querySelector('[data-bn=end]').textContent=t('結束','End');
 }
 banner.addEventListener('click',async ev=>{
  const b=ev.target.closest('[data-bn]');if(!b||busy)return;const s=get();if(s?.status!=='active')return;
  if(b.dataset.bn==='resume'){showPage('routines');open(()=>window.CFitRoutines?.refresh?.());paintBanner();return;}
  if(!confirm(t('結束本次訓練？已完成組別保留，剩餘組別不會新增紀錄。','End workout? Completed sets are kept; unfinished sets are not logged.')))return;
  busy=true;try{await cloud().mutateWorkoutSession({type:'finish',sessionId:s.id,expectedCount:s.results.length});}catch(err){alert(err?.message||err);}finally{busy=false;bnSig='';paintBanner();window.CFitRoutines?.refresh?.();}
 });
 setInterval(paintBanner,250);paintBanner();
 window.CFitWorkoutUI={open,start,reset,pause,refresh:render,get opened(){return opened;}};
})();
