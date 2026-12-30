'use strict';
// Settings-page public-library update tests. Extracts the shipped diff /
// update / render helpers from cloud-sync-fedb-v1.js with stubbed catalog
// fetch and DOM; no Firebase or production data is touched.
// Run: node tests/public-update.cjs
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');

const cloud = fs.readFileSync(path.resolve(__dirname, '../cloud-sync-fedb-v1.js'), 'utf8');
const index = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
const grab = (start, end) => {
  const a = cloud.indexOf(start), b = cloud.indexOf(end, a);
  assert(a >= 0 && b > a, 'extract ' + start);
  return cloud.slice(a, b);
};

const identity = grab('const adminEmail', 'function ownerPublicBase');
const stableBlock = grab('function stable(v){', 'const dbExercise=');
const galleryLimit = grab('const galleryLimit=', '\n');
const galleryConsts = grab('const systemGalleryKeys=', 'const listDocId=');
const normalizeGallery = grab('function normalizeGallery(data){', '\nfunction thumbnailListener');
const publicGallery = grab('const publicGalleryLimit=', 'function publicCatalogRow');
const updateBlock = grab('async function fetchPublicCatalog', '\nfunction publicListener');
const definitionBlock = grab('// A detail edit is scoped', '\nwindow.CloudTraining=');

const editableDefinition = row => ({
  name: String(row.name || '').trim(),
  description: String(row.description || '').trim().replace(/\r\n?/g, '\n'),
  video: String(row.videoUrl || '').trim(),
  equipment: [...(row.equipments || [])].sort(),
  primary: [...(row.primaryMuscles || [])].sort(),
  secondary: [...(row.secondaryMuscles || [])].sort(),
  primaryText: String(row.primaryManual || '').trim(),
  secondaryText: String(row.secondaryManual || '').trim(),
});

const elements = {};
const nav = { onLine: true };
const el = id => elements[id] || (elements[id] = { hidden: false, disabled: false, textContent: '', onclick: null });
for (const id of ['cfitPublicUpdateCard','cfitPublicUpdateTitle','cfitPublicUpdateDesc','cfitPublicUpdateMeta','cfitPublicUpdateBtn','cfitPublicUpdateResult']) el(id);

const api = new Function('window', 'document', 'navigator', 'safeThumbnail', `
  let user=null, isAdmin=false, adminManage=false, generation=1, modeSwitching=false, writing=false;
  let shared=new Map(), personal=new Map(), pendingPersonal=new Map(),
      memberShared=new Map(), thumbnailOverrides=new Map();
  let localStore={version:1,definitions:{},records:{},settings:{}};
  let publicUpdatePromise=null, publicCatalogCheckedAt=null, publicCatalogTotal=null,
      publicUpdateResult=null, publicUpdateError='';
  const retainedPublicIds=new Set();
  let fetchCount=0, refreshCount=0, freshRows=[], fetchError=null, fetchGate=null;
  const copy=x=>JSON.parse(JSON.stringify(x));
  const startupT=(zh,en)=>document.documentElement.lang==='en'?en:zh;
  const thumbnailPrefix='exercise-thumbnail-';
  const validThumbnailId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(id);
  const isReady=()=>true, flush=async()=>true;
  const validDefinition=e=>typeof e?.name==='string'&&!!e.name.trim();
  const refresh=()=>{refreshCount++;};
  const displayedDefinition=(id,e)=>e;
  const currentCatalog=()=>new Map(shared);
  const $=q=>window.__elements[q.slice(1)]||null;
  const sdk={db:{},collection:(db,...parts)=>({path:parts.join('/')}),
    getDocs:async()=>{fetchCount++;if(fetchGate)await fetchGate;
      if(fetchError)throw fetchError;
      return {docs:freshRows.map(row=>({id:row.id,data:()=>copy(row)}))};}};
  ${identity}
  const writesPublic=id=>canManagePublic()&&String(id).startsWith('pub-');
  const withoutHistory=e=>{const out=copy(e);delete out.history;delete out.rpe;return out;};
  const privateDefinition=e=>{const out=copy(e);delete out.history;delete out.rpe;delete out.publicGallery;delete out.localizedText;return out;};
  ${stableBlock}
  ${galleryLimit}
  ${galleryConsts}
  ${normalizeGallery}
  ${publicGallery}
  ${definitionBlock}
  ${updateBlock}
  return {
    set(state){
      user=state.user??null; isAdmin=!!state.isAdmin; adminManage=!!state.adminManage;
      authenticatedUser=state.authenticatedUser??state.user??null;
      memberVip=!!state.memberVip; memberVvip=!!state.memberVvip;
      shared=new Map(Object.entries(copy(state.shared||{})));
      personal=new Map(Object.entries(copy(state.personal||{})));
      pendingPersonal=new Map(); memberShared=new Map();
      thumbnailOverrides=new Map(Object.entries(copy(state.gallery||{})));
      localStore={version:1,definitions:copy(state.localDefinitions||{}),records:{},settings:{}};
      localData=copy(localStore);
      freshRows=copy(state.fresh||[]); fetchError=state.fetchError||null; fetchGate=state.fetchGate||null;
      fetchCount=0; refreshCount=0;
      publicUpdatePromise=null; publicCatalogCheckedAt=null; publicCatalogTotal=null;
      publicUpdateResult=null; publicUpdateError=''; retainedPublicIds.clear();
      document.documentElement.lang=state.lang||'zh-Hant';
    },
    updatePublicCatalog, renderPublicUpdateCard, diffPublicCatalog,
    sharedRow:id=>shared.get(id), sharedIds:()=>[...shared.keys()].sort(),
    personalRow:id=>personal.get(id),
    stats:()=>({fetchCount,refreshCount,total:publicCatalogTotal,checkedAt:publicCatalogCheckedAt,
      retained:[...retainedPublicIds],result:publicUpdateResult,error:publicUpdateError}),
  };
`)({ FIREBASE_ADMIN_EMAIL: 'owner@example.test', __elements: elements,
     StrengthApp: { editableDefinition, normalizeCatalogExercise: e => e, systemGalleryIds: () => [], refreshThumbnails: () => {}, refreshQuota: () => {} } },
   { documentElement: { lang: 'zh-Hant' } },
   nav,
   x => (typeof x === 'string' ? x : ''));

const owner = { uid: 'owner', email: 'owner@example.test', emailVerified: true, providerData: [{ providerId: 'google.com' }] };
const member = { uid: 'member', email: 'member@example.test', emailVerified: true, providerData: [{ providerId: 'google.com' }] };
const pub = (id, over = {}) => ({
  id, name: '動作' + id, nameEn: 'Move ' + id, description: '官方說明', descriptionEn: 'Official',
  equipments: ['barbell'], primaryMuscles: ['quads'], secondaryMuscles: [],
  primary: '股四頭肌', secondary: '', primaryManual: '', secondaryManual: '',
  imageStartUrl: 'https://img.test/' + id + '-start.webp', imageEndUrl: '',
  thumbnailUrl: 'https://img.test/' + id + '-start.webp',
  imageFrames: ['https://img.test/' + id + '-start.webp'],
  videoUrl: '', ...over,
});

(async () => {
  // 1) Added / updated-unmodified / protected-modified / removed-retained,
  //    plus media-only protection split.
  const modifiedCopy = { ...pub('pub-mod'), name: '我的改名', _cfitModified: true, _cfitMediaModified: false };
  api.set({
    user: member,
    shared: {
      'pub-keep': pub('pub-keep'),
      'pub-upd': pub('pub-upd'),
      'pub-mod': pub('pub-mod'),
      'pub-gone': pub('pub-gone'),
      'pub-media': pub('pub-media'),
      'pub-defonly': pub('pub-defonly'),
    },
    personal: { 'pub-mod': modifiedCopy },
    gallery: {
      'pub-media': { images: [], cover: '', hiddenSystem: ['system:start'] },
      'pub-defonly': { images: [], cover: '', hiddenSystem: ['system:start'] },
    },
    fresh: [
      pub('pub-keep'),
      pub('pub-upd', { description: '新版說明' }),
      pub('pub-mod', { description: '官方改版說明' }),
      pub('pub-new'),
      pub('pub-media', { imageStartUrl: 'https://img.test/new-start.webp', thumbnailUrl: 'https://img.test/new-start.webp', imageFrames: ['https://img.test/new-start.webp'] }),
      pub('pub-defonly', { description: '定義更新照常流入' }),
    ],
  });
  const r1 = await api.updatePublicCatalog();
  assert.deepEqual(
    { added: r1.added, updated: r1.updated, protected: r1.protected, removedRetained: r1.removedRetained, total: r1.total },
    { added: 1, updated: 2, protected: 2, removedRetained: 1, total: 6 });
  assert.equal(api.sharedRow('pub-upd').description, '新版說明', 'unmodified updated');
  assert.equal(api.sharedRow('pub-new').name, '動作pub-new', 'added visible');
  assert.equal(api.sharedRow('pub-gone').name, '動作pub-gone', 'disappeared row retained');
  assert.deepEqual(api.stats().retained, ['pub-gone']);
  assert.deepEqual(api.personalRow('pub-mod'), modifiedCopy, 'personal copy untouched');
  assert.equal(api.stats().fetchCount, 1, 'exactly one catalog read');
  assert.ok(api.stats().checkedAt > 0);
  assert.match(el('cfitPublicUpdateResult').textContent, /新增 1、已更新 2、已修改受保護 2、已下架保留 1/);
  assert.match(el('cfitPublicUpdateMeta').textContent, /公用動作共 6 個｜上次檢查：/);
  assert.equal(el('cfitPublicUpdateCard').hidden, false);
  assert.equal(el('cfitPublicUpdateBtn').disabled, false);

  // 2) No-change re-check (retained still missing) says up to date.
  const r2 = await api.updatePublicCatalog();
  assert.deepEqual([r2.added, r2.updated, r2.protected, r2.removedRetained], [0, 0, 0, 0]);
  assert.equal(el('cfitPublicUpdateResult').textContent, '公用庫已是最新。');
  assert.equal(api.sharedRow('pub-gone').name, '動作pub-gone', 'retained survives re-check');

  // 3) Offline: no fetch, current catalog kept, retryable message.
  api.set({ user: member, shared: { 'pub-a': pub('pub-a') }, fresh: [pub('pub-b')] });
  nav.onLine = false;
  await assert.rejects(api.updatePublicCatalog());
  nav.onLine = true;
  assert.equal(api.stats().fetchCount, 0, 'offline does not fetch');
  assert.deepEqual(api.sharedIds(), ['pub-a']);
  assert.match(api.stats().error, /離線/);

  // 4) 429 / permission errors keep current catalog.
  for (const [err, pattern] of [
    [{ code: 'resource-exhausted', message: 'Quota exceeded' }, /429/],
    [{ code: 'permission-denied', message: 'no' }, /權限不足/],
    [{ code: 'unavailable', message: 'offline' }, /離線/],
  ]) {
    api.set({ user: member, shared: { 'pub-a': pub('pub-a') }, fresh: [pub('pub-b')], fetchError: err });
    await assert.rejects(api.updatePublicCatalog());
    assert.deepEqual(api.sharedIds(), ['pub-a'], 'catalog kept on failure');
    assert.match(api.stats().error, pattern);
    assert.equal(el('cfitPublicUpdateBtn').disabled, false, 'retryable');
  }

  // 5) Concurrent presses share one request.
  let release;
  const gate = new Promise(res => { release = res; });
  api.set({ user: member, shared: { 'pub-a': pub('pub-a') }, fresh: [pub('pub-a')], fetchGate: gate });
  const p1 = api.updatePublicCatalog(), p2 = api.updatePublicCatalog();
  assert.equal(p1, p2, 'same in-flight promise');
  assert.equal(el('cfitPublicUpdateBtn').disabled, true);
  assert.equal(el('cfitPublicUpdateBtn').textContent, '更新中…');
  release();
  await p1;
  assert.equal(api.stats().fetchCount, 1);

  // 6) Guest can use it.
  api.set({ user: null, shared: { 'pub-a': pub('pub-a') }, fresh: [pub('pub-a'), pub('pub-b')] });
  const rg = await api.updatePublicCatalog();
  assert.equal(rg.added, 1);
  assert.equal(el('cfitPublicUpdateCard').hidden, false);

  // 7) Admin-manage: card hidden, update refused without fetching.
  api.set({ user: owner, isAdmin: true, adminManage: true, shared: { 'pub-a': pub('pub-a') }, fresh: [pub('pub-b')] });
  api.renderPublicUpdateCard();
  assert.equal(el('cfitPublicUpdateCard').hidden, true);
  await assert.rejects(api.updatePublicCatalog(), /管理員模式/);
  assert.equal(api.stats().fetchCount, 0);

  // 8) English UI text.
  api.set({ user: member, lang: 'en', shared: { 'pub-a': pub('pub-a') }, fresh: [pub('pub-a'), pub('pub-b')] });
  await api.updatePublicCatalog();
  assert.equal(el('cfitPublicUpdateTitle').textContent, 'Public library update');
  assert.equal(el('cfitPublicUpdateBtn').textContent, 'Check for public library updates');
  assert.match(el('cfitPublicUpdateResult').textContent, /Added 1, updated 0, protected \(your edits\) 0, unpublished kept 0\./);
  assert.match(el('cfitPublicUpdateMeta').textContent, /Public exercises: 2 \| Last checked: /);

  // 9) Shipped settings card + cache version.
  for (const id of ['cfitPublicUpdateCard', 'cfitPublicUpdateTitle', 'cfitPublicUpdateDesc', 'cfitPublicUpdateMeta', 'cfitPublicUpdateBtn', 'cfitPublicUpdateResult'])
    assert.ok(index.includes('id="' + id + '"'), id);
  assert.ok(index.includes('cloud-sync-fedb-v1.js?v=20261230-pubupdate1'));

  console.log('public-update: all tests passed');
})().catch(e => { console.error(e); process.exit(1); });
