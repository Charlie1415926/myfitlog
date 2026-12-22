const {chromium}=require('playwright'), fs=require('fs'), http=require('http'), assert=require('node:assert/strict'), path=require('path');
const catalog=JSON.parse(fs.readFileSync('assets/catalog-storage-v3.json')).files.flatMap(f=>JSON.parse(fs.readFileSync(f)));
assert.equal(catalog.length,973);
const first=catalog[0];
const source=fs.readFileSync('index.html','utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,'').replace(/\{%[^%]*%\}/g,'').replace(/<script[^>]+src="(?:firebase-config\.js|cloud-sync-fedb-v1\.js[^"]*)"[^>]*><\/script>/g,'');
const stub=`<script>window.__owner='A';window.__loggedIn=true;window.__writes=[];window.__galleries={};window.__lists=[{id:'fixture-list',name:'Fixture',icon:'brand',exerciseIds:[]}];window.FIREBASE_CONFIG={projectId:'mock'};window.CloudTraining={configured:true,ready:true,get hasUser(){return window.__loggedIn},thumbnailReady:true,listsReady:true,get favoriteScope(){return window.__loggedIn?window.__owner:null},getGallery:id=>structuredClone(window.__galleries[id]||{images:[],cover:'',hiddenSystem:[]}),getLists:()=>window.__loggedIn?structuredClone(window.__lists):[],onLocalSave:hint=>{window.__writes.push(hint);return true},flushNow:()=>Promise.resolve(),get storageMode(){return 'overlay-v3'},getPerformanceStats:()=>({}),getMigrationStatus:()=>({})};</script>`;
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=','base64');
const server=http.createServer((req,res)=>{
 const p=new URL(req.url,'http://localhost').pathname;
 if(p==='/'){res.setHeader('content-type','text/html; charset=utf-8');res.end(source.replace('</head>',stub+'</head>'));return;}
 if(p==='/assets/exercise-ai/manifest.json'){res.setHeader('content-type','application/json');res.end(JSON.stringify(catalog.flatMap(e=>[e.id+'-start',e.id+'-end'])));return;}
 if(/\.(png|webp|svg)$/.test(p)){res.setHeader('content-type','image/png');res.end(png);return;}
 if(p.startsWith('/assets/')&&p.endsWith('.js')&&fs.existsSync('.'+p)){res.setHeader('content-type','text/javascript; charset=utf-8');res.end(fs.readFileSync('.'+p));return;}
 res.setHeader('content-type','application/json');res.end('{}');
});
const viewportCases=[{width:1280,height:900},{width:390,height:844},{width:320,height:568},{width:844,height:390}];
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 try{
 for(const viewport of viewportCases){
  const mobile=viewport.width<950;
  const page=await browser.newPage({viewport,isMobile:mobile,hasTouch:mobile,deviceScaleFactor:1});
  page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.request().url().startsWith('http://127.0.0.1:')?r.continue():r.abort());
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.evaluate(items=>{StrengthApp.replaceExercises(items);window.__lists[0].exerciseIds=state.exercises.slice(0,120).map(e=>e.id)},catalog);
  await page.waitForFunction(()=>document.querySelectorAll('#resultList .result').length===973&&systemGalleryReady);
  const layout=await page.evaluate(()=>{const root=document.scrollingElement,list=document.getElementById('resultList'),header=document.getElementById('cfitSearchHeader');return {rootHeight:root.scrollHeight,rootClient:root.clientHeight,listHeight:list.clientHeight,listScroll:list.scrollHeight,listOverflow:getComputedStyle(list).overflowY,rootOverflow:getComputedStyle(root).overflowY,bodyOverflow:getComputedStyle(document.body).overflowY,header:document.querySelector('.topbar').getBoundingClientRect().top,filter:document.querySelector('.filter-row').getBoundingClientRect().top,headerBottom:header.getBoundingClientRect().bottom,nav:document.querySelector('.tabs').getBoundingClientRect().top,countTop:document.getElementById('resultCount').getBoundingClientRect().top,rootWidth:root.scrollWidth,clientWidth:root.clientWidth,separate:!header.contains(list)&&!header.contains(document.getElementById('resultCount'))}});
  assert(layout.rootHeight>layout.rootClient,JSON.stringify({viewport,layout}));
  assert.equal(layout.rootWidth,layout.clientWidth,JSON.stringify({viewport,layout}));
  assert.equal(layout.listHeight,layout.listScroll,JSON.stringify({viewport,layout}));
  assert.equal(layout.listOverflow,'visible');
  assert(!['hidden','clip'].includes(layout.rootOverflow)&&!['hidden','clip'].includes(layout.bodyOverflow));
  assert(layout.separate&&layout.headerBottom<layout.nav-40&&layout.countTop>=layout.headerBottom-1,JSON.stringify({viewport,layout}));
  // A transparent sticky wrapper leaves three floating controls without a rectangular backdrop.
  const floatingStyle=()=>page.evaluate(()=>{const h=document.querySelector('#cfitSearchHeader'),f=document.querySelector('#searchFilters'),b=document.querySelector('.topbar');return {header:getComputedStyle(h).backgroundColor,blur:getComputedStyle(h).backdropFilter,headerMask:getComputedStyle(h).maskImage,filterMask:getComputedStyle(f).maskImage,filterOpacity:getComputedStyle(f).opacity,brandOpacity:getComputedStyle(b).opacity,theme:document.documentElement.dataset.theme}});
  for(const theme of ['dark','light']){
   await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
   const before=await floatingStyle();
   assert.equal(before.theme,theme);assert.equal(before.header,'rgba(0, 0, 0, 0)');assert.equal(before.blur,'none');assert.equal(before.headerMask,'none');assert.equal(before.filterMask,'none');assert.equal(before.filterOpacity,'1');assert.equal(before.brandOpacity,'1');
   // Place a known result at the edge of the floating filters, using native page scroll.
   await page.evaluate(()=>{const card=document.querySelectorAll('#resultList .result')[24];window.scrollTo(0,window.scrollY+card.getBoundingClientRect().top-document.querySelector('#searchFilters').getBoundingClientRect().bottom+20)});
   await page.waitForFunction(()=>document.querySelectorAll('#resultList .result')[24].dataset.searchFade==='partial');
   const fade=await page.evaluate(()=>{const cards=document.querySelectorAll('#resultList .result'),card=cards[24],hidden=document.querySelector('#resultList [data-search-fade="hidden"]');return {cut:parseFloat(card.style.getPropertyValue('--cfit-fade-cut')),solid:parseFloat(card.style.getPropertyValue('--cfit-fade-solid')),mask:getComputedStyle(card).maskImage,hidden:hidden?getComputedStyle(hidden).visibility:null,hiddenPointer:hidden?getComputedStyle(hidden).pointerEvents:null,active:document.querySelectorAll('#resultList [data-search-fade]').length,untouched:getComputedStyle(cards[45]).maskImage,gridMask:getComputedStyle(document.getElementById('resultList')).maskImage,rootScroll:window.scrollY}});
   assert(fade.cut>10&&fade.solid>fade.cut&&fade.mask.includes('linear-gradient')&&fade.rootScroll>0,JSON.stringify({viewport,theme,fade}));
   assert.equal(fade.hidden,'hidden');assert.equal(fade.hiddenPointer,'none');assert(fade.active<30);assert.equal(fade.untouched,'none');assert.equal(fade.gridMask,'none');
   assert.deepEqual(await floatingStyle(),before);
   await page.evaluate(()=>window.scrollTo(0,0));
   await page.waitForFunction(()=>document.querySelectorAll('#searchResultsPanel [data-search-fade]').length===0);
  }
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  console.log('PASS independently floating header, viewport-local fading and both themes',viewport);
  // Check native scrollbar reaches the bottom and the last card clears the fixed bottom navigation.
  await page.evaluate(()=>window.scrollTo(0,document.scrollingElement.scrollHeight));
  const last=await page.evaluate(()=>({bottom:document.querySelector('#resultList .result:last-child').getBoundingClientRect().bottom,nav:document.querySelector('.tabs').getBoundingClientRect().top}));
  assert(last.bottom<=last.nav+1,JSON.stringify({viewport,last}));
  await page.evaluate(()=>window.scrollTo(0,0));
  if(mobile)await page.evaluate(()=>window.scrollTo(0,2200));
  else{await page.mouse.move(viewport.width/2,Math.round((layout.headerBottom+layout.nav)/2));await page.mouse.wheel(0,2200);await page.waitForFunction(()=>window.scrollY>1000);}
  const actual=await page.evaluate(()=>({top:window.scrollY,header:document.querySelector('.topbar').getBoundingClientRect().top,filter:document.querySelector('.filter-row').getBoundingClientRect().top,countTop:document.getElementById('resultCount').getBoundingClientRect().top,inner:document.getElementById('resultList').scrollTop}));
  assert(actual.top>0&&actual.inner===0);assert.equal(actual.header,layout.header);assert.equal(actual.filter,layout.filter);assert(actual.countTop<0);
  const firstVisible=()=>page.evaluate(()=>{const list=document.getElementById('resultList'),top=document.getElementById('cfitSearchHeader').getBoundingClientRect().bottom,bottom=document.querySelector('.tabs').getBoundingClientRect().top;return [...list.querySelectorAll('.result')].find(e=>{const r=e.getBoundingClientRect();return r.top>=top&&r.top<bottom-12;})?.dataset.id||[...list.querySelectorAll('.result')].find(e=>{const r=e.getBoundingClientRect();return r.bottom>top+12&&r.top<bottom-12;})?.dataset.id});
  let id=await firstVisible();assert(id);
  await page.locator('#resultList [data-id="'+id+'"]').evaluate(b=>b.click());
  assert.equal(await page.locator('[data-page="detail"].page').isVisible(),true);
  assert.equal(await page.locator('#searchFilters').isVisible(),false);
  assert.equal(await page.evaluate(()=>getSelected().id),id);
  assert.equal(await page.locator('#detailBackLabel').innerText(),'返回');
  assert.equal(await page.locator('[data-exercise-gallery]').isVisible(),true);
  assert.equal(await page.locator('#histDate').count(),1);
  assert.equal(await page.evaluate(()=>window.scrollY),0);
  // Background gallery refresh while away must not reset search scroll.
  await page.evaluate(()=>StrengthApp.refreshThumbnails());
  await page.locator('#detailBack').click();
  assert.equal(await page.evaluate(()=>window.scrollY),actual.top);
  assert.equal(await page.locator('#detailPanel').isVisible(),false);
  // Search filters, including secondary muscles, preserved across detail/edit.
  await page.locator('#visualIncludeSecondary').check();
  await page.locator('#muscleFilter').selectOption('chest');
  await page.locator('#equipmentFilter').selectOption('啞鈴');
  await page.locator('#keyword').fill('推');
  const n=await page.locator('#resultList .result').count();assert(n>0);
  await page.evaluate(()=>window.scrollTo(0,150));
  id=await firstVisible();assert(id);
  const saved=await page.evaluate(()=>({filters:{...state.filters},secondary:document.getElementById('visualIncludeSecondary').checked,top:window.scrollY}));
  await page.locator('#resultList [data-id="'+id+'"]').evaluate(b=>b.click());
  await page.locator('#editExercise').click();
  assert(await page.locator('#formRoot').isVisible());
  await page.locator('#cancelForm').click();
  assert(await page.locator('#detailPanel').isVisible());
  assert.equal(await page.evaluate(()=>getSelected().id),id);
  // Draft content survives leaving and reopening the same detail.
  const note=page.locator('.qh-note-slot').first();
  assert(await page.locator('#detailPanel .qh-unified').isVisible());await page.locator('#detailPanel .qh-unified').click();await page.keyboard.insertText('navigation draft');assert((await note.textContent()).includes('navigation draft'));
  await page.locator('#detailBack').click();
  assert.deepEqual(await page.evaluate(()=>({filters:{...state.filters},secondary:document.getElementById('visualIncludeSecondary').checked,top:window.scrollY})),saved);
  await page.locator('#resultList [data-id="'+id+'"]').evaluate(b=>b.click());
  assert((await note.textContent()).includes('navigation draft'));
  await page.locator('#detailBack').click();
  console.log('Search scroll, filters, detail, edit cancel and draft PASS',viewport);
  // Folder direct return, and search-inside-folder preview return.
  await page.locator('.tab[data-page="lists"]').click();
  await page.locator('[data-folder-open="fixture-list"]').click();
  const folderRows=page.locator('[data-list-exercise]');assert.equal(await folderRows.count(),120);
  const folderButton=folderRows.nth(35);await folderButton.scrollIntoViewIfNeeded();
  const folderY=await page.evaluate(()=>window.scrollY);
  await folderButton.evaluate(b=>b.click());
  assert.equal(await page.locator('#detailBackLabel').innerText(),'返回');
  assert(await page.locator('.tab[data-page="lists"]').evaluate(e=>e.classList.contains('active')));
  await page.locator('#detailBack').click();assert(await page.locator('#cfitAddToFolder').isVisible());
  assert(Math.abs(await page.evaluate(()=>window.scrollY)-folderY)<=2);
  await page.locator('#cfitSearchFolder').click();
  await page.locator('#cfitListSearchQuery').fill('推');
  await page.locator('[data-list-match]').first().click();
  await page.locator('#cfitListOpenDetails').click();
  assert(await page.locator('#detailPanel').isVisible());
  await page.locator('#detailBack').click();
  assert(await page.locator('#cfitListSearchDialog').isVisible());
  assert.equal(await page.locator('#cfitListSearchQuery').inputValue(),'推');
  await page.locator('#cfitListSearchClose').click();
  console.log('Folder navigation PASS',viewport);
  // All entry surfaces open the same history dialog. Return to the exact modal and overview positions.
  await page.evaluate(()=>{
   state.exercises[0].history=Array.from({length:22},(_,i)=>({id:'fixture-record-'+i,date:'2026-12-'+String(22-i).padStart(2,'0'),time:'10:00',content:'test '+i+'\n10 kg × 10 下 × 2 組',rpe:6}));
   state.exercises[1].history=[{id:'fixture-second',date:'2026-12-22',time:'09:00',content:'other exercise',rpe:5}];showPage('history');
  });
  const historyEid=await page.evaluate(()=>String(state.exercises[0].id));
  const record=page.locator('#historyOverview .history-day-entry[data-hid="fixture-record-12"]');
  const dialog=page.locator('#exerciseHistoryDialog');
  await record.scrollIntoViewIfNeeded();
  await record.locator('.record-check').check();
  assert.equal(await dialog.isVisible(),false);
  assert(await record.locator('.record-check').evaluate(e=>e.checked));
  await record.locator('.exercise-thumb').scrollIntoViewIfNeeded();
  const thumb=await record.locator('.exercise-thumb').boundingBox();assert(thumb);
  if(mobile)await page.touchscreen.tap(thumb.x+thumb.width/2,thumb.y+thumb.height/2);
  else await page.mouse.click(thumb.x+thumb.width/2,thumb.y+thumb.height/2);
  assert(await dialog.isVisible());assert.equal(await page.locator('#detailPanel').isVisible(),false);
  assert.equal(await dialog.getAttribute('data-eid'),historyEid);
  assert.equal(await dialog.locator('.record-highlight').getAttribute('data-record-id'),'fixture-record-12');
  assert.equal(await dialog.locator('#exerciseHistoryDetailsLabel').innerText(),'動作詳情');
  const overviewTop=await page.evaluate(()=>window.scrollY);assert(overviewTop>0);
  // Modal header and new controls remain visible without overlap on mobile.
  const modalLayout=await dialog.evaluate(e=>{const h=e.querySelector('header').getBoundingClientRect(),b=e.querySelector('#exerciseHistoryDetails').getBoundingClientRect(),x=e.querySelector('.exercise-history-close').getBoundingClientRect();return {width:e.clientWidth,scroll:e.scrollHeight,client:e.clientHeight,header:h.height,details:b.width,close:x.width,detailsRight:b.right,closeLeft:x.left,closeRight:x.right,headerRight:h.right}});
  assert(modalLayout.scroll>modalLayout.client&&modalLayout.details>40&&modalLayout.close>=44&&modalLayout.detailsRight<=modalLayout.closeLeft&&modalLayout.closeRight<=modalLayout.headerRight+1,JSON.stringify({viewport,modalLayout}));
  await dialog.evaluate(e=>e.scrollTop=Math.min(e.scrollHeight-e.clientHeight,e.scrollTop+130));
  const modalTop=await dialog.evaluate(e=>e.scrollTop);assert(modalTop>0);
  await dialog.locator('#exerciseHistoryDetails').click();
  assert.equal(await dialog.isVisible(),false);assert(await page.locator('#detailPanel').isVisible());
  assert.equal(await page.evaluate(()=>String(getSelected().id)),historyEid);
  assert.equal(await page.evaluate(()=>window.scrollY),0);
  assert.equal(await page.locator('#detailBackLabel').innerText(),'返回');
  assert.equal(await page.locator('#detailBack').getAttribute('aria-label'),'返回訓練紀錄');
  assert(await page.locator('.tab[data-page="history"]').evaluate(e=>e.classList.contains('active')));
  await page.locator('#detailBack').click();
  assert(await dialog.isVisible());assert.equal(await dialog.getAttribute('data-eid'),historyEid);
  assert.equal(await dialog.locator('.record-highlight').getAttribute('data-record-id'),'fixture-record-12');
  assert.equal(await dialog.evaluate(e=>e.scrollTop),modalTop);
  assert(Math.abs(await page.evaluate(()=>window.scrollY)-overviewTop)<=2);
  assert(await record.locator('.record-check').evaluate(e=>e.checked));
  // Existing edit opens a stacked modal and cancel returns without writing.
  await dialog.locator('[data-record-id="fixture-record-12"] .eh-record-edit').click();
  assert(await page.locator('#recordEditDialog').isVisible());
  await page.locator('#cancelRecordEdit').click();
  assert(await dialog.isVisible());
  assert.equal(await page.evaluate(()=>window.__writes.length),0);
  await dialog.locator('.exercise-history-close').click();
  await page.waitForFunction(()=>!document.querySelector('#exerciseHistoryDialog').open&&!document.querySelector('#exerciseHistoryDialog').dataset.eid);
  assert(Math.abs(await page.evaluate(()=>window.scrollY)-overviewTop)<=2);
  // Name and training content follow the same route and highlight the same record.
  for(const selector of ['.record-open-button','.history-entry-content']){
   await record.locator(selector).click();
   assert(await dialog.isVisible());assert.equal(await dialog.locator('.record-highlight').getAttribute('data-record-id'),'fixture-record-12');
   assert.equal(await page.locator('#detailPanel').isVisible(),false);
   await dialog.locator('.exercise-history-close').click();
   await page.waitForFunction(()=>!document.querySelector('#exerciseHistoryDialog').open&&!document.querySelector('#exerciseHistoryDialog').dataset.eid);
  }
  // A change of account must dismiss and clear any private modal context.
  await record.locator('.record-open-button').click();
  await page.evaluate(()=>{window.__owner='B';StrengthApp.refreshThumbnails()});
  assert.equal(await dialog.isVisible(),false);
  assert.equal(await dialog.locator('.history-item').count(),0);
  await page.evaluate(()=>{window.__owner='A';StrengthApp.refreshThumbnails()});
  // Also reject restoring a private modal from a different account while in detail.
  await record.locator('.record-open-button').click();
  await dialog.locator('#exerciseHistoryDetails').click();
  await page.evaluate(()=>{window.__owner='B';StrengthApp.refreshThumbnails()});
  assert.equal(await dialog.isVisible(),false);assert.equal(await page.locator('#detailPanel').isVisible(),false);
  await page.evaluate(()=>{window.__owner='A';StrengthApp.refreshThumbnails()});
  await page.locator('.tab[data-page="search"]').click();
  assert.deepEqual(await page.evaluate(()=>({...state.filters})),saved.filters);
  assert.equal(await page.evaluate(()=>window.scrollY),saved.top);
  console.log('PASS unified history entry, details, nested edit cancel, both scroll positions and account isolation',viewport);
  // Locale/theme switch on detail and account isolation fallback.
  await page.locator('#resultList [data-id="'+id+'"]').evaluate(b=>b.click());
  await page.evaluate(()=>document.getElementById('mf-language-switch').click());
  await page.waitForFunction(()=>document.documentElement.lang==='en');
  assert.equal(await page.locator('#detailBackLabel').innerText(),'Back');
  await page.evaluate(()=>document.documentElement.dataset.theme='light');
  assert(await page.locator('#detailBack').isVisible());
  await page.evaluate(()=>{window.__owner='B';StrengthApp.refreshThumbnails()});
  assert(await page.locator('#resultList').isVisible());
  assert.equal(await page.locator('#detailPanel').isVisible(),false);
  assert.equal(await page.evaluate(()=>window.__writes.length),0);
  if(viewport.width===1280){
   // Exercise editing and creation still open the saved item, even if the filter no longer matches it.
   await page.evaluate(()=>{window.__owner='A';if(document.documentElement.lang==='en')document.getElementById('mf-language-switch').click()});
   await page.waitForFunction(()=>document.documentElement.lang==='zh-Hant');
   await page.locator('#resultList [data-id="'+id+'"]').evaluate(b=>b.click());
   const before=await page.evaluate(()=>({id:getSelected().id,history:structuredClone(getSelected().history||[])}));
   await page.locator('#editExercise').click();
   await page.locator('#formName').fill('Fixture renamed exercise');
   await page.locator('#saveExercise').click();
   assert(await page.locator('#detailPanel').isVisible());
   assert.deepEqual(await page.evaluate(()=>({id:getSelected().id,history:structuredClone(getSelected().history||[])})),before);
   assert.equal(await page.evaluate(()=>getSelected().name),'Fixture renamed exercise');
   await page.locator('#detailBack').click();
   assert.deepEqual(await page.evaluate(()=>({...state.filters})),saved.filters);
   await page.locator('.tab[data-page="add"]').click();
   await page.locator('#formName').fill('Fixture new exercise');
   await page.locator('#formRoot input[name="pm"][value="chest"]').check();
   await page.locator('#formEquipments input[name="equipments"][value="啞鈴"]').check();
   await page.locator('#saveExercise').click();
   assert(await page.locator('#detailPanel').isVisible());
   assert.equal(await page.evaluate(()=>getSelected().name),'Fixture new exercise');
   assert.equal(await page.evaluate(()=>state.exercises.length),974);
   // Save a workout in the isolated fixture; no calls to the actual cloud.
   await page.locator('#detailPanel .qh-unified').click();
   await page.keyboard.insertText('fixture workout');
   await page.locator('#addHist').click();
   assert.equal(await page.evaluate(()=>getSelected().history.length),1);
   assert.equal(await page.evaluate(()=>getSelected().history[0].content),'fixture workout');
   assert.equal(await page.evaluate(()=>window.__writes.length),3);
   await page.locator('#detailBack').click();
   assert.deepEqual(await page.evaluate(()=>({...state.filters})),saved.filters);
   console.log('PASS edit save, new exercise save and workout save (mock only)');
  }
  assert.deepEqual(errors,[],JSON.stringify({viewport,errors}));
  console.log('PASS',viewport,'layout',layout,'filters',saved,'no writes and no page errors');
  await page.close();
 }
 }finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exit(1)});
