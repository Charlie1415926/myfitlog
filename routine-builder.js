/* CFitLog routine UI. Uses the existing catalog and account-scoped settings API. */
(function(){
  'use strict';
  const M=window.CFitRoutineModel,root=document.getElementById('cfitRoutineRoot');
  if(!root||!M)return;
  const t=(zh,en)=>document.documentElement.lang==='en'?en:zh;
  const escHtml=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const id=()=>globalThis.crypto?.randomUUID?.()||'rt-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  const cloud=()=>window.CloudTraining;
  const byId=()=>new Map((window.StrengthApp?.getExercises?.()||[]).map(x=>[String(x.id),x]));
  const name=e=>String(exerciseName(e)||e.name||e.id);
  const muscleName=m=>muscleLabels([m])[0]||m;
  const opt=(value,label,selected)=>'<option value="'+escHtml(value)+'"'+(String(value)===String(selected)?' selected':'')+'>'+escHtml(label)+'</option>';
  const button=(action,label,cls='',extra='')=>'<button type="button" class="rt-btn '+cls+'" data-rt-action="'+action+'" '+extra+'>'+escHtml(label)+'</button>';
  const freshSet=()=>({id:id(),type:'working',side:'normal',kg:null,reps:null,repsMax:null,seconds:null});
  const fmtRest=v=>v?Math.floor(v/60)+':'+String(v%60).padStart(2,'0'):'';
  const parseRest=v=>{v=String(v).trim();if(!v||v==='0')return 0;const m=v.match(/^(\d+)(?::([0-5]?\d))?$/);if(!m)return NaN;return m[2]===undefined?Number(m[1]):Number(m[1])*60+Number(m[2]);};
  let draft=null,expected=null,dirty=false,busy=false,scope=null,epoch=0,dragged=null,pickerOpen=false,modelOpen=false;
  let query='',equipment='',muscle='',source='',limit=40,timer=null,timerJob=null;
  let lastError='',startRetry=null;const expandedPlans=new Set();
  const renderedMarkup=new WeakMap();
  // Keep the actual interactive DOM nodes when a background sync returns identical data.
  // Replacing a button between pointerdown and pointerup cancels the click on touch/desktop.
  function updateMarkup(host,markup){if(renderedMarkup.get(host)===markup)return false;host.innerHTML=markup;renderedMarkup.set(host,markup);return true;}
  function setText(el,value){if(el&&el.textContent!==value)el.textContent=value;}
  function active(){return document.documentElement.dataset.cfitPage==='routines';}
  function stopTimer(){clearInterval(timerJob);timerJob=null;timer=null;}
  function reset(){window.CFitWorkoutUI?.reset();clearTimeout(startRetry);startRetry=null;epoch++;draft=null;expected=null;dirty=false;busy=false;scope=null;lastError='';query=equipment=muscle=source='';limit=40;pickerOpen=false;modelOpen=false;dragged=null;stopTimer();root.replaceChildren();}
  function syncScope(){const next=cloud()?.favoriteScope||null;if(next!==scope){reset();scope=next;}}
  function ready(){return !!(cloud()?.routinesReady&&!cloud()?.isAdmin);}
  function plans(){return cloud()?.getRoutines?.()||[];}
  function actionError(err){lastError=err?.message||String(err);const el=root.querySelector('[data-rt-error]');if(el){el.textContent=lastError;el.hidden=false;}else render();toast(lastError);}
  function clearError(){lastError='';const el=root.querySelector('[data-rt-error]');if(el){el.textContent='';el.hidden=true;}}
  function showDraft(plan,revision=null){
    stopTimer();draft=M.copy(plan);expected=revision;dirty=revision===null;pickerOpen=false;query=equipment=muscle=source='';limit=40;modelOpen=false;lastError='';render();
    root.scrollIntoView({block:'start',behavior:'auto'});
  }
  function newPlan(){if(plans().length>=cloud().routineLimit){actionError(t('已達課表數量上限','Routine limit reached'));return;}showDraft({id:id(),title:'',items:[],revision:'',createdAt:'',updatedAt:''});}

  function setLine(item){
    const groups=[];
    for(const st of item.sets){const key=[st.type,st.side,st.kg,st.reps,st.repsMax,st.seconds].join('|');const g=groups.find(x=>x.key===key);if(g)g.n++;else groups.push({key,st,n:1});}
    return groups.map(({st,n})=>{
      const type=st.type==='warmup'?t('暖身 ','Warm-up '):st.type==='drop'?t('遞減 ','Drop '):'';
      const kg=st.kg==null?'':st.kg+' kg × ';
      const reps=item.mode==='time'?(st.seconds??'—')+' '+t('秒','sec'):item.mode==='range'?((st.reps??'—')+'–'+(st.repsMax??'—')+' '+t('下','reps')):((st.reps??'—')+' '+t('下','reps'));
      const side=st.side==='right'?t('（右側）',' (Right)'):st.side==='left'?t('（左側）',' (Left)'):'';return type+kg+reps+' × '+n+' '+t('組','sets')+side;
    });
  }
  function planThumbs(p,db){
    return '<div class="rt-plan-thumbs">'+p.items.map(x=>{const e=db.get(x.exerciseId);return '<span class="rt-plan-thumb" title="'+escHtml(e?name(e):x.nameSnapshot)+'">'+(e?exerciseThumb(e):'<span class="exercise-thumb"></span>')+'<small>'+x.sets.length+' '+t('組','sets')+'</small></span>';}).join('')+'</div>';
  }
  function planDetail(p,db){
    return '<div class="rt-plan-detail">'+p.items.map((x,i)=>{const e=db.get(x.exerciseId);
      return '<div class="rt-plan-ex">'+(e?exerciseThumb(e):'<span class="exercise-thumb"></span>')+'<div class="rt-plan-ex-main"><span class="rt-plan-ex-no">'+String(i+1).padStart(2,'0')+'.</span><strong data-cfit-user-text>'+escHtml(e?name(e):x.nameSnapshot)+'</strong><small>'+escHtml(e?primaryTrainingSummary(e):t('動作暫不可用','Unavailable'))+'</small>'+(x.note?'<small class="rt-plan-note" data-cfit-user-text>'+escHtml(x.note)+'</small>':'')+'<div class="rt-plan-sets">'+setLine(x).map(l=>'<span>'+escHtml(l)+'</span>').join('')+'</div></div></div>';}).join('')+'</div>';
  }
  function listView(){
    const list=plans(),quota=cloud().routineLimit,session=cloud().getWorkoutSession?.();
    // The create button is intentionally outside the replaceable plan-card region.
    // Reuse the existing CFitLog "新增清單" style, including theme overrides.
    if(!root.querySelector('[data-rt-list]')){
      root.innerHTML='<div class="rt-header-box"><div class="rt-heading" data-rt-list><div><h2 data-rt-list-title></h2><div class="muted" data-rt-list-count></div></div><button type="button" class="btn primary small" data-rt-action="new"></button></div></div><div class="rt-warning" role="status" data-rt-error hidden></div><div data-rt-list-content></div>';
    }
    setText(root.querySelector('[data-rt-list-title]'),t('鍛鍊課表','Workout routines'));
    setText(root.querySelector('[data-rt-list-count]'),t('建立可重複使用的訓練安排','Plan and reuse your workouts')+' · '+list.length+(Number.isFinite(quota)?' / '+quota:t('（不限）',' (unlimited)')));
    const create=root.querySelector('[data-rt-action=new]');
    setText(create,t('＋ 建立課表','＋ New routine'));
    create.disabled=busy||list.length>=quota;
    create.title=list.length>=quota?t('已達課表數量上限','Routine limit reached'):'';
    const error=root.querySelector('[data-rt-error]');setText(error,lastError);error.hidden=!lastError;
    const db=list.length?byId():new Map(),host=root.querySelector('[data-rt-list-content]');
    const sessionReady=!!cloud().workoutSessionReady;
    const startReason=busy?t('儲存／同步中，完成後即可開始','Saving/syncing; start will unlock when done'):!sessionReady?(cloud().workoutSessionError||cloud().routineError||t('訓練進度同步中，請稍候','Workout session is syncing; please wait')):'';
    clearTimeout(startRetry);
    if(list.length&&!busy&&!sessionReady)startRetry=setTimeout(()=>{if(active()&&!draft)render();},1500);
    const cards=(list.length?'<div class="rt-plans">'+list.map(p=>{
        const s=M.summary(p,db),names=p.items.slice(0,4).map(x=>db.has(x.exerciseId)?name(db.get(x.exerciseId)):x.nameSnapshot),disabled=busy?' disabled':'';
        const open=expandedPlans.has(p.id);
        return '<article class="rt-card rt-plan'+(open?' rt-plan-open':'')+'"><div class="rt-plan-head"><div><h3 data-cfit-user-text>'+escHtml(p.title)+'</h3><small class="muted">'+s.exercises+' '+t('動作','exercises')+' · '+s.sets+' '+t('組','sets')+'</small></div>'+'<div class="rt-plan-head-btns">'+button('toggle-plan',open?t('收合 ▴','Collapse ▴'):t('展開 ▾','Expand ▾'),'subtle','data-plan="'+p.id+'" aria-expanded="'+open+'"')+'<details class="rt-plan-menu"><summary aria-label="'+t('更多操作','More actions')+'" title="'+t('更多操作','More actions')+'">⋯</summary><div class="rt-plan-menu-list">'+button('edit',t('編輯','Edit'),'','data-plan="'+p.id+'"'+disabled)+button('duplicate',t('複製','Duplicate'),'','data-plan="'+p.id+'" '+(busy||list.length>=quota?'disabled':''))+button('delete',t('刪除','Delete'),'remove','data-plan="'+p.id+'"'+disabled)+(window.CFitSharing?.enabled?button('share',t('分享','Share'),'','data-plan="'+p.id+'"'):'')+'</div></details></div></div>'+(open?planDetail(p,db):planThumbs(p,db)+'<div class="rt-plan-preview" data-cfit-user-text>'+escHtml(names.join(' · ')+(p.items.length>4?' …':''))+'</div>')+
          '<div class="rt-actions">'+button('start',session?.status==='active'&&session.plan?.id===p.id?t('▶ 繼續訓練','▶ Resume workout'):t('▶ 開始訓練','▶ Start workout'),'primary','data-plan="'+p.id+'" '+(busy||!sessionReady||s.sets>300?'disabled title="'+escHtml(s.sets>300?t('組數超過 300，無法開始','Over 300 sets; cannot start'):startReason)+'"':''))+'</div>'+((busy||!sessionReady||s.sets>300)?'<div class="muted" role="status">'+escHtml(s.sets>300?t('組數超過 300，無法開始','Over 300 sets; cannot start'):startReason)+'</div>':'')+'</article>';
      }).join('')+'</div>':'<div class="rt-empty">'+t('尚未建立課表。按「建立課表」開始挑選動作。','No routines yet. Create one to select exercises.')+'</div>');
    updateMarkup(host,cards+(window.CFitSharing?.sharingSectionHtml('routine')||''));
  }
  function setRow(item,s,i){
    const f=(field,label,step='1',max='999')=>'<input class="rt-input" type="text" inputmode="'+(step==='1'?'numeric':'decimal')+'" aria-label="'+escHtml(label)+'" data-rt-field="'+field+'" value="'+(s[field]??'')+'" placeholder="—">';
    const target=item.mode==='time'?f('seconds',t('秒數','Seconds'),'1','7200'):item.mode==='range'?'<div class="rt-range">'+f('reps',t('最低次數','Min reps'))+f('repsMax',t('最高次數','Max reps'))+'</div>':f('reps',t('次數','Reps'));
    return '<div class="rt-set-row" data-set="'+s.id+'"><span class="rt-set-number">'+(i+1)+'</span>'+f('kg',t('重量 kg','Weight kg'),'0.1','2000')+target+'<select class="rt-input" data-rt-field="side" aria-label="'+t('方向','Side')+'">'+opt('normal',t('一般','General'),s.side||'normal')+opt('right',t('右側','Right'),s.side)+opt('left',t('左側','Left'),s.side)+'</select>'+button('remove-set','×','icon remove','aria-label="'+t('移除此組','Remove set')+'" '+(item.sets.length===1?'disabled':''))+'</div>';
  }
  function exerciseCard(item,index,db){
    const e=db.get(item.exerciseId),n=e?name(e):item.nameSnapshot;
    const title=e?exerciseThumb(e):'';
    return '<article class="rt-card exercise" data-item="'+item.id+'"><div class="rt-card-top"><div class="rt-ex-name"><span class="rt-drag" draggable="true" aria-label="'+t('拖曳排序','Drag to reorder')+'" title="'+t('拖曳排序','Drag to reorder')+'">⠿</span>'+title+'<div><h3 data-cfit-user-text>'+escHtml(n)+'</h3><small>'+escHtml(e?primaryTrainingSummary(e):t('動作暫不可用，原始 ID 保留','Unavailable; original ID retained'))+'</small></div></div><div class="rt-reorder">'+button('up','↑','icon','aria-label="'+t('上移','Move up')+'" '+(index===0?'disabled':''))+button('down','↓','icon','aria-label="'+t('下移','Move down')+'" '+(index===draft.items.length-1?'disabled':''))+button('remove-item','×','icon remove','aria-label="'+t('移除動作','Remove exercise')+'"')+'</div></div>'+
      '<div class="rt-options"><label><span class="rt-label">'+t('休息時間（分:秒）','Rest (m:ss)')+'</span><input class="rt-input" type="text" data-rt-field="restSeconds" value="'+fmtRest(item.restSeconds)+'" placeholder="'+t('關閉','Off')+'"></label><label><span class="rt-label">'+t('訓練目標','Target type')+'</span><select class="rt-input" data-rt-field="mode">'+opt('reps',t('固定次數','Reps'),item.mode)+opt('range',t('次數範圍','Rep range'),item.mode)+opt('time',t('持續時間','Duration'),item.mode)+'</select></label></div>'+
      (item.restSeconds?'<div class="rt-toolbar">'+button('timer',t('試用休息計時器','Try rest timer'),'subtle')+'<span class="rt-countdown" data-timer="'+item.id+'" role="status"></span></div>':'')+
      '<label><span class="rt-label">'+t('動作備註','Exercise notes')+'</span><textarea class="rt-input rt-note" maxlength="500" data-rt-field="note" placeholder="'+t('例如：動作節奏、注意事項','Tempo or cues')+'" data-cfit-user-text>'+escHtml(item.note)+'</textarea></label>'+
      '<div class="rt-set-table"><div class="rt-set-row rt-set-head"><span>'+t('組','Set')+'</span><span>KG</span><span>'+({reps:t('次數','Reps'),range:t('次數範圍','Range'),time:t('秒數','Seconds')})[item.mode]+'</span><span>'+t('方向','Side')+'</span><span></span></div>'+item.sets.map((s,i)=>setRow(item,s,i)).join('')+'</div>'+
      button('add-set',t('＋ 新增一組','＋ Add set'),'subtle rt-add-set',item.sets.length>=50?'disabled':'')+'</article>';
  }
  function editor(){
    const db=byId();
    root.innerHTML='<div class="rt-heading"><div class="rt-actions">'+button('back','← '+t('課表','Routines'))+'<h2>'+t(expected===null?'建立課表':'編輯課表',expected===null?'Create routine':'Edit routine')+'</h2></div><div class="rt-actions"><span class="muted" data-rt-dirty></span>'+button('save',t('儲存課表','Save routine'),'primary','data-rt-save')+'</div></div>'+
      '<p class="rt-warning" data-rt-error '+(lastError?'':'hidden')+'>'+escHtml(lastError)+'</p>'+
      '<p class="rt-save-hint" data-rt-save-hint role="status" hidden></p>'+
      '<div class="rt-layout"><div class="rt-main"><div class="rt-card"><label class="rt-label" for="rtTitle">'+t('課表標題','Routine title')+'</label><input id="rtTitle" class="rt-input rt-title" data-rt-field="title" data-cfit-user-text maxlength="80" placeholder="'+t('例如：下肢肌力 A','e.g. Lower body A')+'" value="'+escHtml(draft.title)+'"><div data-rt-summary style="margin-top:13px"></div></div>'+
      button('picker',t('＋ 選擇動作','＋ Choose exercises'),'subtle rt-mobile-only')+
      '<div class="rt-main" data-rt-items>'+(draft.items.length?draft.items.map((item,i)=>exerciseCard(item,i,db)).join(''):'<div class="rt-empty">'+t('從動作庫加入第一個動作。','Select your first exercise from the library.')+'</div>')+'</div>'+
      '</div>'+
      '<aside class="rt-card rt-picker" data-open="'+pickerOpen+'"><div class="rt-picker-head"><h3>'+t('動作庫','Exercise library')+'</h3>'+button('custom',t('＋ 自訂動作','＋ Custom exercise'),'subtle')+'</div>'+
      '<input class="rt-input" data-rt-filter="query" aria-label="'+t('搜尋動作','Search exercises')+'" placeholder="'+t('搜尋動作名稱','Search exercise names')+'" value="'+escHtml(query)+'"><div class="rt-search-grid"><select class="rt-input" data-rt-filter="source" aria-label="'+t('動作來源','Exercise source')+'" data-cfit-user-text></select><select class="rt-input" data-rt-filter="equipment" aria-label="'+t('器材','Equipment')+'">'+opt('',t('所有器材','All equipment'),equipment)+EQUIPMENT_TYPES.map(x=>opt(x,x,equipment)).join('')+'</select><select class="rt-input" data-rt-filter="muscle" aria-label="'+t('肌群','Muscles')+'">'+opt('',t('所有肌群','All muscles'),muscle)+MUSCLES.map(x=>opt(x.id,x.label,muscle)).join('')+'</select><button type="button" class="rt-btn" data-rt-action="muscle-map">'+t('肌群圖查找','Muscle map')+'</button></div>'+
      '<div class="rt-toolbar"><span class="muted" data-rt-count></span>'+button('close-picker',t('完成選擇','Done'),'rt-mobile-only')+'</div><div class="rt-search-list" data-rt-results></div><div data-rt-more></div></aside></div>';
    renderSummary();renderResults();refreshSave();paintTimer();
  }
  function renderSummary(){
    const host=root.querySelector('[data-rt-summary]');if(!draft||!host)return;
    const s=M.summary(draft,byId()),wasOpen=host.querySelector('details')?.open||modelOpen;
    const markup='<div class="rt-summary"><div class="rt-metric"><b>'+s.exercises+'</b><span>'+t('動作','Exercises')+'</span></div><div class="rt-metric"><b>'+s.sets+'</b><span>'+t('總組數','Total sets')+'</span></div><div class="rt-metric"><b>'+s.muscles.length+'</b><span>'+t('主要肌群','Muscles')+'</span></div></div>'+
      '<div class="rt-muscles">'+s.muscles.map(([m,n])=>'<span class="rt-chip">'+escHtml(muscleName(m))+' · '+n+' '+t('組','sets')+'</span>').join('')+'</div>'+
      (s.unavailable?'<p class="rt-warning">'+s.unavailable+' '+t('個動作暫無定義，已保留原始 ID。','unavailable exercises; IDs retained.')+'</p>':'')+
      (s.muscles.length?'<details><summary class="rt-stat-caption" style="cursor:pointer;margin-top:8px">'+t('肌群分布圖','Muscle map')+'</summary><div class="rt-model"></div></details>':'');
    if(!updateMarkup(host,markup))return;
    const details=host.querySelector('details');if(details)details.open=wasOpen;
    const draw=()=>{
      modelOpen=!!details?.open;if(!modelOpen||!details)return;
      const dest=details.querySelector('.rt-model');if(dest.firstChild)return;
      if(typeof createMuscleModel!=='function')return;
      const svg=createMuscleModel(),prefix='rtmap-',rename=new Map();
      svg.querySelectorAll('[id]').forEach(n=>{rename.set(n.id,prefix+n.id);n.id=prefix+n.id;});
      svg.querySelectorAll('*').forEach(n=>{for(const attr of [...n.attributes]){
        if(attr.name==='id')continue;
        const v=attr.value.replace(/url\(#([^)]*)\)/g,(all,key)=>rename.has(key)?'url(#'+rename.get(key)+')':all);
        if(v!==attr.value)n.setAttribute(attr.name,v);
        else if(attr.value[0]==='#'&&rename.has(attr.value.slice(1)))n.setAttribute(attr.name,'#'+rename.get(attr.value.slice(1)));
      }});
      const primary=new Set(s.muscles.map(x=>x[0])),secondary=new Set(s.secondary);
      svg.querySelectorAll('[data-muscle]').forEach(n=>{if(primary.has(n.dataset.muscle))n.classList.add('primary');else if(secondary.has(n.dataset.muscle))n.classList.add('secondary');});
      dest.append(svg);
    };
    if(details){details.addEventListener('toggle',draw);if(details.open)draw();}
  }
  function renderResults(){
    const host=root.querySelector('[data-rt-results]');if(!host||!draft)return;
    // Get the exact same account-scoped folders as 我的清單 (including shared
    // copies in its system 新增動作 folder). No new Firestore reads or writes.
    const lists=cloud()?.listsReady?(cloud().getLists?.()||[]):[];
    const created=lists.find(x=>x.system),folders=lists.filter(x=>!x.system);
    const folder=source==='created'?created:source.startsWith('list:')?folders.find(x=>'list:'+x.id===source):null;
    const select=root.querySelector('[data-rt-filter=source]');
    let options=opt('',t('所有動作','All exercises'),source)+opt('created',t('我的新增動作','My created exercises'),source);
    if(folders.length)options+='<optgroup label="'+t('自建清單','My lists')+'">'+folders.map(x=>opt('list:'+x.id,x.name+(x.legacyName?t('（舊清單）',' (legacy list)'):''),source)).join('')+'</optgroup>';
    if(source.startsWith('list:')&&!folder)options+=opt(source,t('清單暫不可用','List unavailable'),source);
    updateMarkup(select,options);
    if(select.value!==source)select.value=source;
    const db=byId(),libraryIds=cloud()?.getCustomIds?.(),allowed=new Set([...(Array.isArray(libraryIds)?libraryIds.map(String):[])]),selectable=e=>e&&!e._cfitMissingDefinition&&(allowed.has(String(e.id))||String(e.id).startsWith('pub-')),pool=source?(folder?.exerciseIds||[]).map(id=>db.get(String(id))).filter(selectable):[...db.values()].filter(selectable);
    const q=query.trim().toLowerCase(),rows=pool.filter(e=>(!q||listExerciseMatches(e,q))&&(!equipment||equipmentsOf(e).includes(equipment))&&(!muscle||(e.primaryMuscles||[]).includes(muscle)||(e.secondaryMuscles||[]).includes(muscle)));
    setText(root.querySelector('[data-rt-count]'),rows.length+' '+t('個動作','exercises'));
    const markup=rows.slice(0,limit).map(e=>'<button type="button" class="rt-result" data-rt-action="add-exercise" data-exercise="'+escHtml(e.id)+'" '+(draft.items.length>=80?'disabled':'')+'>'+exerciseThumb(e)+'<span class="rt-result-text"><strong data-cfit-user-text>'+escHtml(name(e))+'</strong><small>'+escHtml(primaryTrainingSummary(e))+'</small></span><span class="rt-plus">+</span></button>').join('')||'<div class="rt-empty">'+(source&&!cloud()?.listsReady?t('正在同步你的動作清單…','Syncing your exercise lists…'):source.startsWith('list:')&&!folder?t('此清單暫不可用，請選擇其他來源。','This list is unavailable; choose another source.'):t('找不到符合條件的動作','No matching exercises'))+'</div>';
    updateMarkup(host,markup);
    updateMarkup(root.querySelector('[data-rt-more]'),rows.length>limit?button('more',t('顯示更多動作','Show more exercises'),'subtle rt-add-set'):'');
  }
  const normName=v=>String(v||'').trim().replace(/\s+/g,' ').toLowerCase();
  function uniqueTitle(base){const taken=new Set(plans().map(x=>normName(x.title)));let suffix=t('（副本）',' (copy)'),title=base.slice(0,80-suffix.length)+suffix,n=2;while(taken.has(normName(title))){suffix=t('（副本'+n+'）',' (copy '+n+')');title=base.slice(0,80-suffix.length)+suffix;n++;}return title;}
  function saveIssues(){
    if(!draft)return [];
    const issues=[];
    const add=(message,target)=>issues.push({message,target});
    if(!draft.title.trim())add(t('請輸入課表標題','Enter a routine title'),root.querySelector('#rtTitle'));else if(plans().some(x=>x.id!==draft.id&&normName(x.title)===normName(draft.title)&&(expected===null||normName(x.title)!==normName(plans().find(y=>y.id===draft.id)?.title))))add(t('已有相同名稱的課表，請換一個名稱','A routine with this name already exists'),root.querySelector('#rtTitle'));
    if(!draft.items.length)add(t('請至少加入一個動作','Add at least one exercise'),root.querySelector('[data-rt-action=picker]'));
    // Planned weight, reps and duration are optional; blank targets can be
    // filled in during a workout. Only invalid entered values block saving.
    for(const item of draft.items){
      for(const [i,set] of item.sets.entries()){
        const prefix=item.nameSnapshot+' '+t('第 '+(i+1)+' 組：','set '+(i+1)+': ');
        const fieldEl=field=>root.querySelector('[data-item="'+item.id+'"] [data-set="'+set.id+'"] [data-rt-field="'+field+'"]');
        function number(field,min,max,integer,label){
          const v=set[field];if(v==null)return;
          if(!Number.isFinite(v)||v<min||v>max||integer&&!Number.isInteger(v))
            add(prefix+label+' '+min+'–'+max+(integer?t('（整數）',' (whole number)'):''),fieldEl(field));
        }
        number('kg',0,2000,false,t('重量須介於','Weight must be'));
        if(item.mode==='time')number('seconds',1,7200,true,t('秒數須介於','Seconds must be'));
        else{
          number('reps',1,999,true,t(item.mode==='range'?'最低次數須介於':'次數須介於','Reps must be'));
          if(item.mode==='range'){
            number('repsMax',1,999,true,t('最高次數須介於','Max reps must be'));
            if(set.reps!=null&&set.repsMax!=null&&set.repsMax<set.reps)
              add(prefix+t('最高次數不得低於最低次數','Max reps cannot be below min reps'),fieldEl('repsMax'));
          }
        }
      }
    }
    return issues;
  }
  function refreshSave(){
    const issues=saveIssues(),invalid=new Set(issues.map(x=>x.target).filter(Boolean));
    for(const el of root.querySelectorAll('.rt-input[aria-invalid=true]'))if(!invalid.has(el))el.removeAttribute('aria-invalid');
    for(const el of invalid)if(el.matches('.rt-input'))el.setAttribute('aria-invalid','true');
    const message=issues.slice(0,3).map(x=>x.message).join('；')+(issues.length>3?t('；另有 '+(issues.length-3)+' 個欄位需修正','; '+(issues.length-3)+' more fields to fix'):'');
    root.querySelectorAll('[data-rt-save-hint]').forEach(el=>{setText(el,message);el.hidden=!message;});
    // Keep the save button actionable so tapping it explains what is missing.
    // Invalid drafts never reach the storage API.
    root.querySelectorAll('[data-rt-save]').forEach(b=>{b.disabled=busy;b.title=message;});
    const label=root.querySelector('[data-rt-dirty]');setText(label,busy?t('儲存中…','Saving…'):dirty?t('未儲存','Unsaved'):'');
    return issues;
  }
  function paintTimer(){
    root.querySelectorAll('[data-timer]').forEach(e=>e.textContent='');
    if(!timer)return;
    const secs=Math.max(0,Math.ceil((timer.end-Date.now())/1000)),el=root.querySelector('[data-timer="'+timer.item+'"]');
    if(el)el.textContent=secs?Math.floor(secs/60)+':'+String(secs%60).padStart(2,'0'):t('休息完成','Rest complete');
    if(!secs){clearInterval(timerJob);timerJob=null;timer=null;}
  }
  function render(){
    if(!active())return;
    syncScope();
    if(!ready()){root.innerHTML='<div class="rt-card"><h2>'+t('鍛鍊課表','Workout routines')+'</h2><p class="muted">'+escHtml(cloud()?.routineError||t('等待個人資料同步…','Waiting for private data…'))+'</p></div>';return;}
    if(window.CFitWorkoutUI?.opened){window.CFitWorkoutUI.refresh(true);return;}
    if(draft)editor();else listView();
  }
  function refresh(){
    if(!active())return;
    const oldScope=scope;syncScope();
    if(window.CFitWorkoutUI?.opened&&ready()){window.CFitWorkoutUI.refresh();return;}
    if(!draft||oldScope!==scope||!root.querySelector('[data-rt-items]')||!ready()){render();return;}
    // Sync must never replace current input elements while typing.
    renderResults();renderSummary();refreshSave();
  }
  function changed(){dirty=true;clearError();refreshSave();}
  function structural(){changed();editor();}
  function rowOf(target){return draft?.items.find(x=>x.id===target.closest('[data-item]')?.dataset.item);}
  async function save(){
    if(!draft||busy||!ready())return;
    const issues=refreshSave();
    if(issues.length){
      const first=issues[0];
      let target=first.target;
      if(target&&!target.getClientRects().length)target=root.querySelector('[data-rt-filter=source]');
      if(target?.getClientRects().length){target.scrollIntoView({block:'center',behavior:'auto'});target.focus({preventScroll:true});}
      toast(issues.map(x=>x.message).slice(0,3).join('；'));return;
    }
    const runEpoch=epoch,oldScope=scope;
    try{
      const normalized=M.normalize(draft,{strict:true});
      busy=true;refreshSave();clearError();
      await cloud().mutateRoutines({type:'save',id:normalized.id,plan:normalized,expectedRevision:expected,revision:id()});
      if(epoch!==runEpoch||scope!==oldScope)return;
      draft=null;dirty=false;expected=null;stopTimer();toast(t('課表已儲存','Routine saved'));
    }catch(err){if(epoch===runEpoch&&scope===oldScope)actionError(err);}
    finally{if(epoch===runEpoch&&scope===oldScope){busy=false;if(!draft)render();else refreshSave();}}
  }
  async function removePlan(plan){
    if(!plan||busy||!confirm(t('確定刪除這份課表？不會刪除訓練紀錄。','Delete this routine? Training records will not be deleted.')))return;
    const run=epoch;busy=true;
    try{await cloud().mutateRoutines({type:'delete',id:plan.id,expectedRevision:plan.revision});if(run===epoch)toast(t('課表已刪除','Routine deleted'));}
    catch(err){if(run===epoch)actionError(err);}
    finally{if(run===epoch){busy=false;render();}}
  }
  root.addEventListener('input',e=>{
    if(!draft||busy)return;const el=e.target,filter=el.dataset.rtFilter,field=el.dataset.rtField;
    if(filter){if(filter==='query'){query=el.value;limit=40;renderResults();}return;}
    if(field==='title'){draft.title=el.value;changed();return;}
    const item=rowOf(el);if(!item)return;
    if(field==='note'){item.note=el.value;changed();return;}
    if(['kg','reps','repsMax','seconds'].includes(field)){
      const set=item.sets.find(s=>s.id===el.closest('[data-set]')?.dataset.set);if(!set)return;
      set[field]=el.value.trim()===''?null:Number(el.value);changed();
    }
  });
  root.addEventListener('change',e=>{
    if(!draft||busy)return;const el=e.target,filter=el.dataset.rtFilter,field=el.dataset.rtField;
    if(filter==='source'||filter==='equipment'||filter==='muscle'){if(filter==='source')source=el.value;else if(filter==='equipment')equipment=el.value;else muscle=el.value;limit=40;renderResults();return;}
    const item=rowOf(el);if(!item)return;
    if(field==='mode'){item.mode=el.value;structural();}
    if(field==='restSeconds'){item.restSeconds=parseRest(el.value);if(timer?.item===item.id)stopTimer();structural();}
    if(field==='side'){const s=item.sets.find(s=>s.id===el.closest('[data-set]')?.dataset.set);if(s){s.side=el.value;changed();}}
  });
  root.addEventListener('click',e=>{
    const b=e.target.closest('[data-rt-action]');if(!b||b.disabled)return;
    if(busy){toast(t('請等待目前操作完成','Please wait for the current operation'));return;}
    if(!ready()){actionError(cloud()?.routineError||t('個人資料同步中，請稍候再試','Private data is syncing; try again shortly'));return;}
    const action=b.dataset.rtAction,plan=plans().find(p=>p.id===b.dataset.plan);
    if(action==='toggle-plan'&&plan){expandedPlans.has(plan.id)?expandedPlans.delete(plan.id):expandedPlans.add(plan.id);render();return;}
    if(action==='resume'){window.CFitWorkoutUI.open(render);return;}
    if(action==='start'&&plan){
      const run=epoch;busy=true;listView();
      window.CFitWorkoutUI.start(plan,render).catch(err=>{if(run===epoch)actionError(err);}).finally(()=>{if(run===epoch){busy=false;if(!window.CFitWorkoutUI.opened)render();}});
      return;
    }
    if(action==='new'){try{newPlan();}catch(err){actionError(err);}return;}
    if(action==='edit'&&plan){showDraft(plan,plan.revision);return;}
    if(action==='duplicate'&&plan){
      if(plans().length>=cloud().routineLimit)return;
      const duplicate=M.copy(plan);duplicate.id=id();duplicate.title=uniqueTitle(plan.title);duplicate.revision='';duplicate.createdAt='';duplicate.updatedAt='';
      showDraft(duplicate);return;
    }
    if(action==='delete'){void removePlan(plan);return;}
    if(action==='share'&&plan){window.CFitSharing?.openShareDialog('routine',plan.id);return;}
    if(!draft)return;
    if(action==='save'){void save();return;}
    if(action==='back'){
      if(dirty&&!confirm(t('捨棄未儲存的課表變更？','Discard unsaved changes?')))return;
      draft=null;dirty=false;expected=null;lastError='';stopTimer();render();return;
    }
    if(action==='custom'){showPage('add');return;}
    if(action==='muscle-map'){window.CFitRoutineMuscle=id=>{muscle=id;limit=40;const sel=root.querySelector('[data-rt-filter=muscle]');if(sel)sel.value=id;renderResults();};window.CFitOpenMuscleMap?.('routine');return;}
    if(action==='picker'||action==='close-picker'){pickerOpen=action==='picker';root.querySelector('.rt-picker').dataset.open=String(pickerOpen);if(pickerOpen)root.querySelector('.rt-picker').scrollIntoView({block:'start'});else root.querySelector('.rt-main').scrollIntoView({block:'start'});return;}
    if(action==='more'){limit+=40;renderResults();return;}
    if(action==='add-exercise'){
      const x=byId().get(b.dataset.exercise);if(!x||draft.items.length>=80)return;
      if(x._cfitShared&&window.CFitSharing?.enabled){
        const run=epoch;busy=true;
        window.CFitSharing.ensureOwnExercise(String(x.id)).then(newId=>{
          if(run!==epoch)return;busy=false;
          const own=byId().get(newId);if(!own||!draft)return;
          draft.items.push({id:id(),exerciseId:String(own.id),nameSnapshot:name(own).slice(0,240),note:'',restSeconds:0,mode:'reps',sets:[freshSet()]});
          structural();toast(t('已複製並加入 '+name(own),'Copied and added '+name(own)));
        }).catch(err=>{if(run===epoch){busy=false;actionError(err);}});
        return;
      }
      const scroll=root.querySelector('[data-rt-results]')?.scrollTop||0;
      draft.items.push({id:id(),exerciseId:String(x.id),nameSnapshot:name(x).slice(0,240),note:'',restSeconds:0,mode:'reps',sets:[freshSet()]});
      structural();root.querySelector('[data-rt-results]').scrollTop=scroll;toast(t('已加入 '+name(x),'Added '+name(x)));return;
    }
    const item=rowOf(b);if(!item)return;
    if(action==='add-set'&&item.sets.length<50){const last=item.sets.at(-1);item.sets.push({...last,id:id()});structural();}
    else if(action==='remove-set'&&item.sets.length>1){item.sets=item.sets.filter(s=>s.id!==b.closest('[data-set]')?.dataset.set);structural();}
    else if(action==='remove-item'){if(timer?.item===item.id)stopTimer();draft.items=draft.items.filter(x=>x!==item);structural();}
    else if(action==='up'||action==='down'){
      const at=draft.items.indexOf(item),to=at+(action==='up'?-1:1);if(to>=0&&to<draft.items.length){[draft.items[at],draft.items[to]]=[draft.items[to],draft.items[at]];structural();}
    }else if(action==='timer'&&item.restSeconds){stopTimer();timer={item:item.id,end:Date.now()+item.restSeconds*1000};timerJob=setInterval(paintTimer,250);paintTimer();}
  });
  root.addEventListener('dragstart',e=>{if(!e.target.closest('.rt-drag')||busy){return;}dragged=rowOf(e.target)?.id;if(dragged){e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',dragged);}});
  root.addEventListener('dragover',e=>{const card=e.target.closest('[data-item]');if(!dragged||!card||card.dataset.item===dragged)return;e.preventDefault();root.querySelectorAll('.rt-drag-over').forEach(n=>n.classList.remove('rt-drag-over'));card.classList.add('rt-drag-over');});
  root.addEventListener('drop',e=>{const card=e.target.closest('[data-item]');if(!dragged||!card||!draft)return;e.preventDefault();const from=draft.items.findIndex(x=>x.id===dragged),to=draft.items.findIndex(x=>x.id===card.dataset.item);dragged=null;if(from>=0&&to>=0&&from!==to){const [item]=draft.items.splice(from,1);draft.items.splice(to,0,item);structural();}});
  root.addEventListener('dragend',()=>{dragged=null;root.querySelectorAll('.rt-drag-over').forEach(n=>n.classList.remove('rt-drag-over'));});
  window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
  function syncTabLanguage(){const tab=document.querySelector('.tab[data-page=routines]');if(tab){tab.setAttribute('aria-label',t('鍛鍊課表','Workout routines'));tab.title=t('鍛鍊課表','Workout routines');}}
  syncTabLanguage();
  let lastLang=document.documentElement.lang;
  new MutationObserver(()=>{const next=document.documentElement.lang;if(next===lastLang)return;lastLang=next;syncTabLanguage();if(active())render();}).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});

  function syncPickerFixed(){
    const picker=root.querySelector('.rt-layout .rt-picker');
    if(!picker)return;
    if(window.innerWidth<=790){picker.style.cssText='';return;}
    const layout=picker.parentElement,lr=layout.getBoundingClientRect();
    const w=(lr.width-18)/2.65,left=lr.right-w;
    picker.style.position='fixed';picker.style.top='154px';picker.style.left=left+'px';picker.style.width=w+'px';picker.style.height='calc(100dvh - 168px)';picker.style.zIndex='33';
  }
  window.addEventListener('resize',()=>requestAnimationFrame(syncPickerFixed));
  new MutationObserver(()=>requestAnimationFrame(syncPickerFixed)).observe(root,{childList:true,subtree:false});
  requestAnimationFrame(syncPickerFixed);
  window.CFitRoutines={open:render,refresh,reset,leave:()=>{stopTimer();window.CFitWorkoutUI?.pause();}};
})();
