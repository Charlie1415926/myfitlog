'use strict';
/* Isolated app UI integration test. Does not contact Firebase or production. */
const { chromium }=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const dir=path.resolve(__dirname,'..');
const html=fs.readFileSync(path.join(dir,'index.html'),'utf8');
const version=html.match(/name="myfitlog-version" content="([^"]+)"/)[1];
const backend=`
let account='fixture-a',storedByAccount={},sessions={},histories={},writes=[];
let folders={
 'fixture-a':[
  {id:'system-created',system:true,name:'新增動作',exerciseIds:['fixture-chest','fixture-back']},
  {id:'upper',name:'上肢',exerciseIds:['fixture-back','fixture-chest']},
  {id:'lower',name:'下肢',exerciseIds:['fixture-legs']},
  {id:'empty',name:'空清單',exerciseIds:[]}
 ],
 'fixture-b':[
  {id:'system-created',system:true,name:'新增動作',exerciseIds:['fixture-legs']},
  {id:'private-b',name:'另一帳號清單',exerciseIds:['fixture-legs']}
 ]
};
window.CloudTraining={
 get favoriteScope(){return account;},routinesReady:true,routineLimit:5,ready:true,canUse:true,hasUser:true,isAdmin:false,configured:false,thumbnailReady:true,listsReady:true,
 workoutSessionReady:true,getWorkoutSession:()=>CFitWorkoutSession.read(sessions[account]||null),
 mutateWorkoutSession:async op=>{
  const plan=op.type==='start'?CFitRoutineModel.read(storedByAccount[account]).find(p=>p.id===op.planId):null;
  const r=CFitWorkoutSession.apply(sessions[account]||null,op,{plan});
  sessions[account]=r.session;
  if(r.record){const h=histories[account]||=( {} );h[r.exerciseId]=CFitWorkoutSession.append(h[r.exerciseId]||[],r.record);}
  StrengthApp.refreshRoutines();return r.session;
 },
 getLists:()=>folders[account]||[],getRoutines:()=>CFitRoutineModel.read(storedByAccount[account]||null),
 mutateRoutines:async operation=>{storedByAccount[account]=CFitRoutineModel.apply(storedByAccount[account]||null,operation);writes.push(operation.type);StrengthApp.refreshRoutines();},
 getGallery:()=>({images:[],cover:'',hiddenSystem:[]}),getPublicGallery:()=>({images:[],cover:'',hiddenSystem:[]}),
 get mode(){return 'member';},get isLocal(){return false;},quotaInfo:()=>({count:0,limit:20}),getCustomIds:()=>[],getPublicText:()=>null,
 get imageLimit(){return 5;},onLocalSave:()=>true
};
window.__changeList=(id,ids)=>{folders[account].find(f=>f.id===id).exerciseIds=ids;StrengthApp.refreshRoutines();};
window.__switchFixture=a=>{StrengthApp.resetAccountScope();account=a;};
window.__routineWrites=()=>writes.slice();window.__workoutRecords=()=>histories[account]||{};
window.__routineData=()=>storedByAccount[account];
window.addEventListener('DOMContentLoaded',()=>{StrengthApp.replaceExercises([
 {id:'fixture-chest',name:'槓鈴臥推',primaryMuscles:['chest'],secondaryMuscles:['triceps'],equipments:['槓鈴'],history:[]},
 {id:'fixture-back',name:'啞鈴划船',primaryMuscles:['lats'],secondaryMuscles:['biceps'],equipments:['啞鈴'],history:[]},
 {id:'fixture-legs',name:'深蹲',primaryMuscles:['quads'],secondaryMuscles:['glutes'],equipments:['槓鈴'],history:[]}
]);});
`;
const server=http.createServer((req,res)=>{
 const p=new URL(req.url,'http://localhost').pathname;
 if(p==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return;}
 if(p==='/cloud-sync-fedb-v1.js'){res.setHeader('Content-Type','application/javascript');res.end(backend);return;}
 if(p==='/version.json'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({version}));return;}
 const f=path.join(dir,p);
 if(['/routine-model.js','/routine-builder.js','/routine-builder.css','/workout-session.js','/routine-workout-ui.js'].includes(p)){res.setHeader('Content-Type',p.endsWith('.css')?'text/css':'application/javascript');res.end(fs.readFileSync(f));return;}
 if(p.endsWith('.js')){res.setHeader('Content-Type','application/javascript');res.end('');return;}
 res.statusCode=404;res.end('');
});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const url='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 try{
 const page=await browser.newPage({viewport:{width:1440,height:950}});
 await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort());
 const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 await page.goto(url);await page.waitForFunction(()=>window.CFitRoutines&&window.CloudTraining&&StrengthApp.getExercises().length===3);
 await page.locator('.tab[data-page="routines"]').click();
 // A sync between press and release must not detach the create button.
 async function clickDuringSync(selector){
  const button=page.locator(selector);
  await button.scrollIntoViewIfNeeded();
  await button.evaluate(el=>{window.__pressedRoutineNode=el;});
  const rect=await button.boundingBox();
  assert.ok(rect,'button must be laid out');
  await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
  await page.mouse.down();
  await page.evaluate(async()=>{
   for(let i=0;i<5;i++)StrengthApp.refreshRoutines();
   document.documentElement.lang=document.documentElement.lang;
   await Promise.resolve();
  });
  assert.equal(await button.evaluate(el=>el===window.__pressedRoutineNode&&el.isConnected),true,'sync must preserve the pressed button');
  await page.mouse.up();
 }
 assert.equal(await page.locator('[data-rt-action=new]').getAttribute('class'),'btn primary small');
 await clickDuringSync('[data-rt-action=new]');
 const hint=page.locator('[data-rt-save-hint]').first(),save=page.locator('[data-rt-save]').first();
 assert.match(await hint.innerText(),/請輸入課表標題.*請至少加入一個動作/);
 assert.equal(await save.isEnabled(),true);
 await save.click();
 assert.equal(await page.locator('#rtTitle').getAttribute('aria-invalid'),'true');
 assert.equal(await page.locator('#rtTitle').evaluate(el=>document.activeElement===el),true);
 assert.deepEqual(await page.evaluate(()=>__routineWrites()),[]);
 await page.locator('#rtTitle').fill('全身肌力 A');
 assert.equal(await hint.innerText(),'請至少加入一個動作');
 await save.click();assert.deepEqual(await page.evaluate(()=>__routineWrites()),[]);
 // Exact membership/order from the account's own folders, then combine filters.
 const source=page.locator('[data-rt-filter=source]');
 const resultIds=()=>page.locator('[data-rt-action=add-exercise]').evaluateAll(els=>els.map(el=>el.dataset.exercise));
 await source.selectOption('created');
 assert.deepEqual(await resultIds(),['fixture-chest','fixture-back']);
 await source.selectOption('list:upper');
 assert.deepEqual(await resultIds(),['fixture-back','fixture-chest']);
 await page.locator('[data-rt-filter=equipment]').selectOption('啞鈴');
 assert.deepEqual(await resultIds(),['fixture-back']);
 await page.locator('[data-rt-filter=equipment]').selectOption('');
 await source.selectOption('list:lower');
 assert.deepEqual(await resultIds(),['fixture-legs']);
 await page.locator('[data-rt-filter=muscle]').selectOption('chest');
 assert.deepEqual(await resultIds(),[]);
 await page.locator('[data-rt-filter=muscle]').selectOption('');
 await source.selectOption('list:empty');
 assert.deepEqual(await resultIds(),[]);
 await page.evaluate(()=>__changeList('empty',['fixture-chest']));
 assert.deepEqual(await resultIds(),['fixture-chest']);
 assert.equal(await source.inputValue(),'list:empty');
 await source.selectOption('created');
 await page.locator('[data-rt-filter=query]').fill('槓鈴臥推');
 assert.equal(await page.locator('[data-rt-action=add-exercise]').count(),1);
 await clickDuringSync('[data-exercise=fixture-chest]');
 assert.equal(await hint.isVisible(),false,'blank planned weight and reps are allowed');
 assert.equal(await page.locator('[data-rt-filter=source]').inputValue(),'created');
 await page.locator('[data-rt-filter=query]').fill('');
 await page.locator('[data-rt-filter=equipment]').selectOption('啞鈴');
 assert.equal(await page.locator('[data-rt-action=add-exercise]').count(),1);
 await page.locator('[data-exercise=fixture-back]').click();
 let first=page.locator('[data-item]').first();
 await first.locator('[data-rt-field=kg]').fill('-5');
 await first.locator('[data-rt-field=reps]').fill('0');
 assert.match(await hint.innerText(),/槓鈴臥推 第 1 組：重量須介於/);
 assert.match(await hint.innerText(),/次數須介於/);
 assert.equal(await first.locator('[data-rt-field=kg]').getAttribute('aria-invalid'),'true');
 await save.click();assert.deepEqual(await page.evaluate(()=>__routineWrites()),[]);
 await first.locator('[data-rt-field=kg]').fill('45.5');await first.locator('[data-rt-field=reps]').fill('8');
 assert.equal(await hint.isVisible(),false);
 await first.locator('[data-rt-field=mode]').selectOption('range');
 await first.locator('[data-rt-field=repsMax]').fill('5');
 assert.match(await hint.innerText(),/最高次數不得低於最低次數/);
 await first.locator('[data-rt-field=mode]').selectOption('reps');
 assert.equal(await hint.isVisible(),false);
 await first.locator('[data-rt-field=note]').fill('慢速下降');await first.locator('[data-rt-field=restSeconds]').selectOption('90');
 await first.locator('[data-rt-action=add-set]').click();assert.equal(await first.locator('[data-set]').count(),2);
 await first.locator('[data-set]').last().locator('[data-rt-field=type]').selectOption('warmup');
 await page.locator('[data-item]').last().locator('[data-rt-action=up]').click();
 assert.match(await page.locator('[data-item]').first().innerText(),/啞鈴划船/);
 await page.locator('[data-rt-summary] details summary').click();
 await page.locator('.rt-model svg').waitFor({state:'attached'});
 assert.equal(await page.locator('.rt-model svg').count(),1);
 await page.screenshot({path:path.join(dir,'tests','routine-desktop.png'),fullPage:false});
 await page.locator('[data-rt-save]').first().click();
 await page.locator('[data-rt-action=edit]').waitFor();
 const saved=await page.evaluate(()=>__routineData().plans[0]);
 assert.equal(saved.items[1].exerciseId,'fixture-chest');assert.equal(saved.items[1].sets[0].kg,45.5);assert.equal(saved.items[1].restSeconds,90);
 assert.equal(saved.items[1].note,'慢速下降');assert.equal(saved.items[1].sets.length,2);
 await page.locator('[data-rt-action=edit]').click();
 await page.setViewportSize({width:390,height:844});
 await page.locator('[data-rt-action=picker]').click();
 await page.locator('[data-rt-filter=equipment]').selectOption('');
 await page.locator('[data-rt-filter=source]').selectOption('list:lower');
 assert.deepEqual(await resultIds(),['fixture-legs']);
 await page.locator('[data-rt-filter=muscle]').selectOption('quads');
 await page.locator('[data-exercise=fixture-legs]').click();
 await page.locator('[data-rt-action=close-picker]').click();
 assert.equal(await page.locator('[data-item]').count(),3);
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
 assert.equal(overflow,false,'mobile viewport horizontally overflows');
 await page.locator('[data-item]').last().locator('[data-rt-field=mode]').selectOption('time');
 await page.locator('[data-item]').last().locator('[data-rt-field=seconds]').fill('7201');
 assert.match(await hint.innerText(),/深蹲 第 1 組：秒數須介於/);
 await page.locator('[data-rt-save]').last().click();
 assert.deepEqual(await page.evaluate(()=>__routineWrites()),['save']);
 await page.locator('[data-item]').last().locator('[data-rt-field=seconds]').fill('30');
 assert.equal(await hint.isVisible(),false);
 await page.screenshot({path:path.join(dir,'tests','routine-mobile.png'),fullPage:false});
 await page.locator('[data-rt-save]').first().click();await page.locator('[data-rt-action=edit]').waitFor();
 await page.locator('[data-rt-action=duplicate]').click();await page.locator('[data-rt-save]').first().click();
 await page.locator('[data-rt-action=delete]').first().waitFor();
 assert.equal(await page.locator('[data-rt-action=delete]').count(),2);
 await page.locator('[data-rt-action=delete]').first().click();
 assert.equal(await page.locator('[data-rt-action=edit]').count(),1);
 // Active training on mobile. Input values survive pause/back and set commits.
 await page.locator('[data-rt-action=start]').click();
 await page.locator('[data-wk-field=count]').fill('12');
 await page.locator('[data-wk-field=kg]').fill('15.5');
 await page.locator('[data-rpe="8"]').click();
 await page.locator('[data-wk-action=back]').click();
 await page.locator('[data-rt-action=resume]').click();
 assert.equal(await page.locator('[data-wk-field=kg]').inputValue(),'15.5');
 assert.equal(await page.locator('[data-wk-field=count]').inputValue(),'12');
 assert.equal(await page.locator('[data-rpe="8"]').getAttribute('aria-pressed'),'true');
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2),false,'mobile training overflow');
 await page.screenshot({path:path.join(dir,'tests','workout-mobile.png'),fullPage:false});
 await page.locator('[data-wk-action=complete]').click();
 await page.waitForFunction(()=>Object.values(__workoutRecords()).flat().length===1);
 const actual=await page.evaluate(()=>Object.values(__workoutRecords()).flat()[0]);
 assert.equal(actual.rpe,8);assert.equal(actual.workout.blocks[0].weightKg,15.5);assert.equal(actual.workout.blocks[0].reps,12);
 await page.locator('[data-wk-action=complete]').click(); // prefilled planned set
 await page.waitForFunction(()=>Object.values(__workoutRecords()).flat().length===2);
 await page.locator('[data-wk-clock]').waitFor({state:'visible'});
 await page.locator('[data-wk-action=dismiss-rest]').click();
 await page.locator('[data-wk-action=skip]').click();
 await page.locator('[data-wk-action=finish]').click();
 await page.locator('[data-wk-action=history]').waitFor();
 assert.equal(await page.evaluate(()=>Object.values(__workoutRecords()).flat().length),2);
 await page.locator('[data-wk-action=back]').first().click();
 await page.evaluate(()=>__switchFixture('fixture-b'));
 await page.locator('.tab[data-page=routines]').click();
 assert.equal(await page.locator('[data-rt-action=edit]').count(),0);assert.equal(await page.locator('[data-rt-action=resume]').count(),0);
 // The same race must not block opening a routine on the narrow mobile layout.
 await clickDuringSync('[data-rt-action=new]');
 await page.locator('#rtTitle').waitFor({state:'visible'});
 await page.locator('[data-rt-action=picker]').click();
 assert.equal(await source.inputValue(),'');
 assert.equal(await source.locator('option[value="list:upper"]').count(),0);
 assert.equal(await source.locator('option[value="list:private-b"]').count(),1);
 await source.selectOption('created');assert.deepEqual(await resultIds(),['fixture-legs']);
 await page.locator('[data-rt-action=close-picker]').click();
 assert.match(await hint.innerText(),/請輸入課表標題.*請至少加入一個動作/);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2),false);
 assert.deepEqual(await page.evaluate(()=>__routineWrites()),['save','save','save','delete']);
 assert.deepEqual(errors.filter(e=>/routine|rt-|CFitRoutine|workout|CFitWorkout/i.test(e)),[]);
 console.log('Browser: stable create and picker buttons during background sync, desktop and mobile, private folder filters, save guidance and invalid input protection, set edits, order, muscle map, save/reopen, duplicate/delete and account isolation passed.');
 }finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exit(1);});
