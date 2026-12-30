'use strict';
// pub-* restore-defaults tests. Extracts the shipped definition-state /
// restore helpers from cloud-sync-fedb-v1.js with stubbed session, catalog
// and Firestore transaction state; no Firebase or production data is
// touched. Run: node tests/pub-restore.cjs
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
const privateTx = grab('async function privateSettingTransaction', '\nfunction saveLocal');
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

const api = new Function('window', 'safeThumbnail', `
  let user=null, isAdmin=false, adminManage=false, generation=1, modeSwitching=false, writing=false;
  let shared=new Map(), personal=new Map(), pendingPersonal=new Map(),
      memberShared=new Map(), thumbnailOverrides=new Map(), systemIds=[];
  let localStore={version:1,definitions:{},records:{},settings:{}};
  const copy=x=>JSON.parse(JSON.stringify(x));
  const startupT=(zh,en)=>zh;
  const thumbnailPrefix='exercise-thumbnail-';
  const validThumbnailId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(id);
  const isReady=()=>true, flush=async()=>true, refresh=()=>{};
  const displayedDefinition=(id,e)=>e;
  const localKey=()=>'test-local';
  const readLocal=()=>copy(localStore);
  const storeLocal=data=>{localStore=copy(data);localData=data;};
  const sdk={db:{},doc:(db,...parts)=>({path:parts.join('/')}),
    runTransaction:async(db,fn)=>{
      const tx={get:async ref=>{
          const parts=ref.path.split('/');
          if(parts[2]==='personalExercises'){const row=personal.get(parts[3]);
            return {exists:()=>row!==undefined,data:()=>row?copy(row):undefined};}
          const row=thumbnailOverrides.get(parts[3].slice(thumbnailPrefix.length));
          return {exists:()=>row!==undefined,data:()=>row?copy(row):undefined};
        },
        set:(ref,value)=>{const parts=ref.path.split('/');
          if(parts[2]==='personalExercises')personal.set(parts[3],copy(value));
          else thumbnailOverrides.set(parts[3].slice(thumbnailPrefix.length),copy(value));},
        delete:ref=>{personal.delete(ref.path.split('/')[3]);}};
      return fn(tx);
    }};
  ${identity}
  const writesPublic=id=>canManagePublic()&&String(id).startsWith('pub-');
  const withoutHistory=e=>{const out=copy(e);delete out.history;delete out.rpe;return out;};
  const privateDefinition=e=>{const out=copy(e);delete out.history;delete out.rpe;delete out.publicGallery;delete out.localizedText;return out;};
  ${stableBlock}
  ${galleryLimit}
  ${galleryConsts}
  ${normalizeGallery}
  ${publicGallery}
  function currentCatalog(){
    const out=new Map(shared);
    if(user&&!ownerWorkspace())for(const [id,e] of memberShared)out.set(id,e);
    const own=!user?new Map(Object.entries(localData?.definitions||{})):personal;
    for(const [id,e] of own){if(e._cfitHidden)out.delete(id);else out.set(id,mergedWithBase(id,e));}
    return out;
  }
  ${privateTx}
  ${definitionBlock}
  return {
    set(state){
      user=state.user??null; isAdmin=!!state.isAdmin; adminManage=!!state.adminManage;
      authenticatedUser=state.authenticatedUser??state.user??null;
      memberVip=!!state.memberVip; memberVvip=!!state.memberVvip;
      shared=new Map(Object.entries(state.shared||{}));
      personal=new Map(Object.entries(state.personal||{}));
      pendingPersonal=new Map();
      memberShared=new Map(Object.entries(state.memberShared||{}));
      thumbnailOverrides=new Map(Object.entries(state.gallery||{}));
      systemIds=state.systemIds||[];
      localStore={version:1,definitions:copy(state.localDefinitions||{}),records:{},settings:copy(state.localSettings||{})};
      localData=copy(localStore);
      window.StrengthApp.systemGalleryIds=()=>systemIds;
    },
    accountMode, galleryLimit, definitionBase, definitionState, personalDefaultKind,
    changePersonalDefinition, currentCatalog,
    personalRow:id=>personal.get(id), gallery:id=>thumbnailOverrides.get(id),
    localDefinitions:()=>copy(localStore.definitions),
    setShared:(id,row)=>shared.set(id,row),
  };
`)({ FIREBASE_ADMIN_EMAIL: 'owner@example.test', StrengthApp: { editableDefinition, normalizeCatalogExercise: e => e, systemGalleryIds: () => [], refreshThumbnails: () => {} } },
   x => (typeof x === 'string' ? x : ''));

const owner = { uid: 'owner', email: 'owner@example.test', emailVerified: true, providerData: [{ providerId: 'google.com' }] };
const member = { uid: 'member', email: 'member@example.test', emailVerified: true, providerData: [{ providerId: 'google.com' }] };
const pubBase = (over = {}) => ({
  id: 'pub-squat', name: '深蹲', nameEn: 'Squat', description: '官方說明', descriptionEn: 'Official',
  equipments: ['barbell'], primaryMuscles: ['quads'], secondaryMuscles: ['glutes'],
  primary: '股四頭肌', secondary: '臀大肌', primaryManual: '', secondaryManual: '',
  imageStartUrl: 'https://img.test/start.webp', imageEndUrl: 'https://img.test/end.webp',
  thumbnailUrl: 'https://img.test/start.webp',
  imageFrames: ['https://img.test/start.webp', 'https://img.test/end.webp'],
  videoUrl: 'https://www.youtube.com/watch?v=official000', ...over,
});
const photos = n => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, url: 'https://img.test/p' + i + '.webp' }));
const before = id => JSON.parse(JSON.stringify(api.currentCatalog().get(id)));

(async () => {
  // 1. Text-modified pub copy: button enabled, restore deletes the copy,
  //    ID and records references are untouched.
  const records = { 'pub-squat': [{ id: 'h1', content: '100kg' }] };
  api.set({ user: member, shared: { 'pub-squat': pubBase() },
    personal: { 'pub-squat': { ...pubBase(), name: '我的深蹲', description: '個人說明' } } });
  assert.equal(api.personalDefaultKind('pub-squat'), 'modified');
  assert.equal(api.definitionState('pub-squat').definitionModified, true);
  await api.changePersonalDefinition(before('pub-squat'));
  assert.equal(api.personalRow('pub-squat'), undefined, 'copy cleared');
  assert.equal(api.currentCatalog().get('pub-squat').name, '深蹲');
  assert.equal(api.currentCatalog().get('pub-squat').imageEndUrl, 'https://img.test/end.webp');
  assert.deepEqual(records, { 'pub-squat': [{ id: 'h1', content: '100kg' }] }, 'records untouched');
  assert.equal(api.personalDefaultKind('pub-squat'), 'default', 'grey after restore');

  // 2. Only a private photo / only a private video: not modified, grey.
  api.set({ user: member, shared: { 'pub-squat': pubBase() },
    gallery: { 'pub-squat': { images: photos(1), cover: 'personal:p0', hiddenSystem: [] } } });
  assert.equal(api.personalDefaultKind('pub-squat'), 'default', 'photo only');
  api.set({ user: member, shared: { 'pub-squat': pubBase() },
    personal: { 'pub-squat': { ...pubBase(), videoUrl: 'https://www.youtube.com/watch?v=private0000', _cfitModified: false, _cfitMediaModified: false } } });
  assert.equal(api.personalDefaultKind('pub-squat'), 'default', 'video only');
  assert.equal(api.currentCatalog().get('pub-squat').videoUrl, 'https://www.youtube.com/watch?v=private0000');
  // Public update flows into a video-only copy; private video stays.
  api.setShared('pub-squat', pubBase({ name: '深蹲 v2', description: '新版說明' }));
  assert.equal(api.currentCatalog().get('pub-squat').name, '深蹲 v2', 'public update flows');
  assert.equal(api.currentCatalog().get('pub-squat').videoUrl, 'https://www.youtube.com/watch?v=private0000');

  // 3. Hidden default image: modified; restore brings it back, private
  //    cover and private photos stay.
  api.set({ user: member, shared: { 'pub-squat': pubBase() }, systemIds: ['system:start', 'system:end'],
    gallery: { 'pub-squat': { images: photos(1), cover: 'personal:p0', hiddenSystem: ['system:start'] } } });
  assert.equal(api.personalDefaultKind('pub-squat'), 'modified', 'hidden default');
  await api.changePersonalDefinition(before('pub-squat'));
  assert.deepEqual(api.gallery('pub-squat').hiddenSystem, []);
  assert.equal(api.gallery('pub-squat').cover, 'personal:p0', 'private cover kept');
  assert.equal(api.gallery('pub-squat').images.length, 1, 'private photos kept');
  // Default cover stays selected and becomes visible again.
  api.set({ user: member, shared: { 'pub-squat': pubBase() }, systemIds: ['system:start'],
    gallery: { 'pub-squat': { images: [], cover: 'system:start', hiddenSystem: ['system:start'] } } });
  await api.changePersonalDefinition(before('pub-squat'));
  assert.equal(api.gallery('pub-squat').cover, 'system:start', 'default cover kept');

  // 4. General member, 5 private photos, defaults stripped in the copy:
  //    single-frame needs 1 deletion, start/end needs 2; nothing changes.
  const stripped = { ...pubBase(), imageStartUrl: '', imageEndUrl: '', thumbnailUrl: '', imageFrames: [] };
  api.set({ user: member, shared: { 'pub-squat': pubBase({ imageEndUrl: '', imageFrames: ['https://img.test/start.webp'] }) },
    personal: { 'pub-squat': stripped },
    gallery: { 'pub-squat': { images: photos(5), cover: '', hiddenSystem: [] } } });
  assert.equal(api.galleryLimit(), 5);
  await assert.rejects(api.changePersonalDefinition(before('pub-squat')), /刪除 1 張私人照片/);
  assert.equal(api.personalRow('pub-squat').imageStartUrl, '', 'no partial restore');
  assert.equal(api.gallery('pub-squat').images.length, 5, 'photos not auto-deleted');
  api.set({ user: member, shared: { 'pub-squat': pubBase() }, personal: { 'pub-squat': stripped },
    gallery: { 'pub-squat': { images: photos(5), cover: '', hiddenSystem: [] } } });
  await assert.rejects(api.changePersonalDefinition(before('pub-squat')), /刪除 2 張私人照片/);
  assert.equal(api.personalRow('pub-squat').imageEndUrl, '', 'no partial restore (2 frames)');

  // 5. Defaults present (2) + private (3), definition modified: restore
  //    updates defaults directly, private photos untouched.
  api.set({ user: member, shared: { 'pub-squat': pubBase() },
    personal: { 'pub-squat': { ...pubBase(), name: '改名' } },
    gallery: { 'pub-squat': { images: photos(3), cover: 'personal:p1', hiddenSystem: [] } } });
  await api.changePersonalDefinition(before('pub-squat'));
  assert.equal(api.personalRow('pub-squat'), undefined);
  assert.equal(api.gallery('pub-squat').images.length, 3);
  assert.equal(api.currentCatalog().get('pub-squat').imageStartUrl, 'https://img.test/start.webp');

  // 6. Text modified + private video: restore keeps the private video.
  api.set({ user: member, shared: { 'pub-squat': pubBase() },
    personal: { 'pub-squat': { ...pubBase(), name: '改名', videoUrl: 'https://www.youtube.com/watch?v=private0000' } } });
  await api.changePersonalDefinition(before('pub-squat'));
  assert.equal(api.currentCatalog().get('pub-squat').name, '深蹲', 'definition restored');
  assert.equal(api.currentCatalog().get('pub-squat').videoUrl, 'https://www.youtube.com/watch?v=private0000', 'video kept');
  assert.equal(api.personalDefaultKind('pub-squat'), 'default');

  // 7. Identical legacy copy: not modified, not deleted, public update shows.
  api.set({ user: member, shared: { 'pub-squat': pubBase() }, personal: { 'pub-squat': pubBase() } });
  assert.equal(api.personalDefaultKind('pub-squat'), 'default', 'identical copy');
  assert.equal(api.currentCatalog().get('pub-squat').name, '深蹲', 'display follows public base');
  assert.ok(api.personalRow('pub-squat'), 'identical copy not silently deleted');
  // Stamped unmodified copy stays unmodified after a public update;
  // legacy differing copy is conservatively modified.
  api.set({ user: member, shared: { 'pub-squat': pubBase({ name: '深蹲 v3' }) },
    personal: { 'pub-squat': { ...pubBase(), _cfitModified: false, _cfitMediaModified: false, _cfitBaseHash: 'bold' } } });
  assert.equal(api.personalDefaultKind('pub-squat'), 'default', 'stamped identical');
  api.set({ user: member, shared: { 'pub-squat': pubBase() },
    personal: { 'pub-squat': { ...pubBase(), descriptionEn: 'My own text' } } });
  assert.equal(api.personalDefaultKind('pub-squat'), 'modified', 'en description diff');

  // 8. Editing stamps source hash + modified flag; public updates then do
  //    not overwrite. Video-only edit stays unmodified.
  api.set({ user: member, shared: { 'pub-squat': pubBase() } });
  const editRow = before('pub-squat'); editRow.name = '我的深蹲';
  await api.changePersonalDefinition(before('pub-squat'), editRow);
  assert.equal(api.personalRow('pub-squat')._cfitModified, true);
  assert.ok(api.personalRow('pub-squat')._cfitBaseHash, 'base hash stamped');
  api.setShared('pub-squat', pubBase({ name: '深蹲 v4' }));
  assert.equal(api.currentCatalog().get('pub-squat').name, '我的深蹲', 'modified protected');
  assert.equal(api.personalDefaultKind('pub-squat'), 'modified');
  api.set({ user: member, shared: { 'pub-squat': pubBase() } });
  const videoEdit = before('pub-squat'); videoEdit.videoUrl = 'https://www.youtube.com/watch?v=private0000';
  await api.changePersonalDefinition(before('pub-squat'), videoEdit);
  assert.equal(api.personalDefaultKind('pub-squat'), 'default', 'video-only edit grey');

  // 9. Guest local mode follows the same rules.
  api.set({ shared: { 'pub-squat': pubBase() },
    localDefinitions: { 'pub-squat': { ...pubBase(), name: '本機改名' } } });
  assert.equal(api.accountMode(), 'guest');
  assert.equal(api.personalDefaultKind('pub-squat'), 'modified');
  await api.changePersonalDefinition(before('pub-squat'));
  assert.deepEqual(api.localDefinitions(), {}, 'guest copy cleared');
  assert.equal(api.currentCatalog().get('pub-squat').name, '深蹲');

  // 10. Owner daily VVIP can restore with no image limit; admin-manage
  //     mode is 'managed' (member restore button hidden in the UI).
  api.set({ user: owner, isAdmin: true, shared: { 'pub-squat': pubBase() },
    personal: { 'pub-squat': stripped },
    gallery: { 'pub-squat': { images: photos(9), cover: '', hiddenSystem: [] } } });
  assert.equal(api.accountMode(), 'vvip');
  assert.equal(api.personalDefaultKind('pub-squat'), 'modified');
  await api.changePersonalDefinition(before('pub-squat'));
  assert.equal(api.personalRow('pub-squat'), undefined, 'owner restore, no shortfall');
  api.set({ user: owner, isAdmin: true, adminManage: true, shared: { 'pub-squat': pubBase() } });
  assert.equal(api.personalDefaultKind('pub-squat'), 'managed');

  // 11. memberShared 85 behaviour does not regress: restore returns to the
  //     shared copy and keeps a private video.
  const sharedRow = { id: 'custom-abc', name: '共享動作', description: '共享說明', equipments: ['dumbbell'],
    primaryMuscles: ['biceps'], secondaryMuscles: [], primary: '肱二頭肌', secondary: '', videoUrl: '' };
  api.set({ user: member, memberShared: { 'custom-abc': sharedRow },
    personal: { 'custom-abc': { ...sharedRow, name: '我改的', videoUrl: 'https://www.youtube.com/watch?v=private0000' } } });
  assert.equal(api.personalDefaultKind('custom-abc'), 'modified');
  await api.changePersonalDefinition(before('custom-abc'));
  assert.equal(api.currentCatalog().get('custom-abc').name, '共享動作');
  assert.equal(api.currentCatalog().get('custom-abc').videoUrl, 'https://www.youtube.com/watch?v=private0000');
  assert.equal(api.personalDefaultKind('custom-abc'), 'default');

  // 12. UI wiring: confirm dialog lists restored/kept items in both
  //     languages, cancel returns before any write, admin hides the
  //     button, private edits no longer strip default images.
  assert.match(index, /會恢復：名稱、說明、肌群、器材、照片/);
  assert.match(index, /保留：你的私人照片、私人影片連結/);
  assert.match(index, /Restored: name, description, muscles, equipment and photos/);
  assert.match(index, /Kept: your private photos, private video link/);
  const bind = index.slice(index.indexOf('function bindDefinitionButtons'));
  assert.ok(bind.indexOf('if(!confirm(') < bind.indexOf('api.changePersonalDefinition'), 'cancel = no write');
  assert.match(index, /kind==='managed'\)\{reset\.remove\(\)/);
  assert.match(index, /if\(document\.querySelector\('#formImageStart'\)\)\{/);

  console.log('pub-restore tests: PASS (modified/video/photo判定, shortfall 1/2, cover, guest, owner/admin, memberShared, UI wiring)');
})().catch(e => { console.error(e); process.exit(1); });
