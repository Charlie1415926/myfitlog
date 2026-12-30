'use strict';
// Per-item sharing (viewer-only) tests: pure model + wiring checks.
// No Firebase or production data is touched. Run: node tests/sharing.cjs
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const SM = require('../sharing-model.js');
const W = require('../workout-session.js');
const cloud = fs.readFileSync(path.resolve(__dirname, '../cloud-sync-fedb-v1.js'), 'utf8');
const index = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
const builder = fs.readFileSync(path.resolve(__dirname, '../routine-builder.js'), 'utf8');
const rules = fs.readFileSync(path.resolve(__dirname, '../firestore.rules'), 'utf8');

// Share validation
assert.equal(SM.validateShareEmail('bad', 'me@x.com').ok, false);
assert.equal(SM.validateShareEmail('me@x.com', 'ME@x.com').error, 'self');
assert.deepEqual(SM.validateShareEmail(' Her@X.com ', 'me@x.com'), { ok: true, email: 'her@x.com' });
assert.doesNotMatch(cloud, /目前僅限 VVIP 互享/);
assert.match(cloud, /publisherCapFor\(accountMode\(\)\)/);

// Bundling strips history/RPE/private fields, skips public exercises
const catalog = new Map([
  ['custom-a', { id: 'custom-a', name: '深蹲', history: [{ id: 1 }], rpe: 8, description: 'd' }],
  ['pub-b', { id: 'pub-b', name: '臥推' }],
]);
const bundled = SM.bundledExercises(['custom-a', 'pub-b', 'custom-a', 'missing'], catalog);
assert.equal(bundled.length, 1);
assert.equal(bundled[0].history, undefined);
assert.equal(bundled[0].rpe, undefined);

// Accept allowance: whole-item, over quota preview only
const bigList = { id: 's1', type: 'list', exercises: Array.from({ length: 11 }, (_, i) => ({ id: 'c' + i })) };
const check = SM.acceptCheck(bigList, [], 'member');
assert.equal(check.ok, false);
assert.equal(check.checks.find(c => c.kind === 'exercises').shortfall, 1);
assert.equal(SM.acceptCheck(bigList, [], 'vvip').ok, true);
const twoLists = [1, 2].map(i => ({ id: 'l' + i, type: 'list', exercises: [] }));
assert.equal(SM.acceptCheck({ id: 'l3', type: 'library', exercises: [] }, twoLists, 'member').ok, false);
assert.equal(SM.allowanceFor('vip').exercises, 50);
assert.equal(SM.publisherCapFor('member'), 2);

// Copy plan: quota, ID remap, public kept, own kept, name dedupe
let n = 0;
const ctx = {
  ownIds: new Set(['custom-own']),
  ownNames: new Set(['深蹲']),
  counts: { exercises: 19, lists: 4, routines: 0 },
  limits: { exercises: 20, lists: 5, routines: 5 },
  newId: p => p + '-new' + (++n),
  suffix: k => k === 1 ? '（副本）' : '（副本' + k + '）',
};
const sharedRoutine = {
  id: 'sr', type: 'routine',
  payload: { plan: { id: 'p1', title: '腿日', revision: 'r1', items: [
    { id: 'i1', exerciseId: 'custom-a', nameSnapshot: '深蹲', note: '', restSeconds: 0, mode: 'reps', sets: [{ id: 's1', type: 'working', side: 'normal', kg: null, reps: 10, repsMax: null, seconds: null }] },
    { id: 'i2', exerciseId: 'pub-b', nameSnapshot: '臥推', note: '', restSeconds: 0, mode: 'reps', sets: [{ id: 's2', type: 'working', side: 'normal', kg: null, reps: 10, repsMax: null, seconds: null }] },
    { id: 'i3', exerciseId: 'custom-own', nameSnapshot: '自己的', note: '', restSeconds: 0, mode: 'reps', sets: [{ id: 's3', type: 'working', side: 'normal', kg: null, reps: 10, repsMax: null, seconds: null }] },
  ] } },
  exercises: [{ id: 'custom-a', name: '深蹲', description: 'd' }],
};
const plan = SM.copyPlan(sharedRoutine, ctx);
assert.equal(plan.ok, true);
assert.equal(plan.toCopy.length, 1);
assert.equal(plan.toCopy[0].definition.name, '深蹲（副本）');
assert.notEqual(plan.idMap['custom-a'], 'custom-a');
assert.equal(plan.idMap['pub-b'], 'pub-b');
assert.equal(plan.idMap['custom-own'], 'custom-own');
// Over exercise quota blocks whole copy
const blocked = SM.copyPlan(sharedRoutine, { ...ctx, counts: { exercises: 20, lists: 0, routines: 0 } });
assert.equal(blocked.ok, false);
assert.equal(blocked.checks.find(c => c.kind === 'exercises').shortfall, 1);
// Single-exercise copy occupies 1, no list/routine quota
const single = SM.copyPlan(sharedRoutine, ctx, 'custom-a');
assert.equal(single.checks.find(c => c.kind === 'routines').need, 0);
assert.equal(single.toCopy.length, 1);

// Library live-sync doc + old 85 dedupe
const doc = SM.buildSharedDoc({ type: 'library', sourceKey: 'library', title: '新增動作', icon: 'brand',
  payload: { exerciseIds: ['custom-a'] }, exercises: bundled,
  owner: { uid: 'u1', email: 'Me@X.com', name: '陳梓旭' }, memberEmails: ['Her@X.com', 'her@x.com'],
  revision: 2, now: '2026-12-30T00:00:00.000Z' });
assert.deepEqual(doc.memberEmails, ['her@x.com']);
assert.equal(doc.ownerEmail, 'me@x.com');
assert.deepEqual(SM.visibleMemberSharedIds(['a', 'b', 'c'], ['b']), ['a', 'c']);
assert.match(cloud, /coveredByLibrary/);
assert.match(cloud, /scheduleShareSync/);

// Shared routine training: record belongs to trainee session, name snapshot kept
const started = W.apply(null, { type: 'start', sessionId: 'sess1' },
  { plan: sharedRoutine.payload.plan, now: '2026-12-30T01:00:00.000Z' });
const done = W.apply(started.session, { type: 'complete', sessionId: 'sess1', index: 0,
  actual: { kg: 60, count: 10, rpe: null } }, { now: '2026-12-30T01:05:00.000Z' });
assert.equal(done.exerciseId, 'custom-a');
assert.equal(done.record.sessionId, 'sess1');
assert.match(cloud, /operation\.sharedItemId/);
assert.match(cloud, /acceptedSharedItems\(\)\.find/);

// Viewer-only wiring, sections, i18n, guest/admin hidden
assert.match(cloud, /與我共享/);
assert.match(cloud, /Shared with me/);
assert.match(cloud, /分享・檢視者/);
assert.match(cloud, /Shared by /);
assert.match(cloud, /sharingEnabled=\(\)=>Boolean\(user&&!canManagePublic\(\)/);
assert.match(index, /sharingSectionHtml\('list'\)/);
assert.match(index, /data-folder-action/);
assert.match(index, /_cfitShared/);
assert.match(builder, /sharingSectionHtml\('routine'\)/);
assert.match(builder, /action==='share'/);
assert.match(cloud, /ensureOwnExercise/);
// Accept/decline/leave state stored in recipient settings, owner-only writes
assert.match(cloud, /sharing-state-v1/);
assert.match(rules, /match \/sharedItems\/\{itemId\}/);
assert.match(rules, /allow read: if isShareOwner\(\) \|\| isShareMember\(\)/);
assert.ok(!/@gmail\.com/.test(rules), 'no real email in repo rules');
// Cancelled share: copies are independent definitions (new IDs), history placeholder retained
assert.notEqual(plan.toCopy[0].definition.id, 'custom-a');
assert.match(cloud, /withReferencedPlaceholders/);

console.log('sharing tests passed');

// List card menu: dropdown like routines, no confirm-menu hack; duplicate op wired
assert.doesNotMatch(index, /按「確定」共用此清單/);
assert.match(index, /cfit-folder-menu-wrap/);
assert.match(index, /data-folder-action/);
for (const label of ['編輯', '複製', '刪除', '共用']) assert.ok(index.includes("listT('" + label + "'"), label);
assert.match(index, /type:'duplicate',id,newId:uid\('list'\)/);
assert.match(cloud, /operation\.type==='duplicate'/);
// Card inner open button must not paint its own glass layer inside the card
assert.match(index, /\.cfit-folder-card>button\.cfit-folder-open\.cfit-folder-open\{background:transparent!important/);

// Copying a fedb personal copy keeps Chinese name + thumbnail, no （副本）
// when the recipient does not already own that name.
{
  const item={type:'list',title:'上肢',payload:{exerciseIds:['fedb-One-Arm_Dumbbell_Row']},
    exercises:[{id:'fedb-One-Arm_Dumbbell_Row',name:'One-Arm Dumbbell Row',
      localizedText:{'zh-Hant':{name:'單臂啞鈴划船'}},thumbnailUrl:'https://example.com/t.webp',primary:'斜方肌'}]};
  const ctx={ownIds:new Set(),ownNames:new Set(),counts:{exercises:0,lists:0,routines:0},
    limits:{exercises:100,lists:25,routines:25},newId:p=>p+'-x1',
    suffix:n=>n===1?'（副本）':'（副本'+n+'）'};
  const plan=SM.copyPlan(item,ctx,'fedb-One-Arm_Dumbbell_Row');
  assert.equal(plan.toCopy[0].definition.name,'單臂啞鈴划船');
  assert.equal(plan.toCopy[0].definition.nameEn,'One-Arm Dumbbell Row');
  assert.equal(plan.toCopy[0].definition.thumbnailUrl,'https://example.com/t.webp');
}
