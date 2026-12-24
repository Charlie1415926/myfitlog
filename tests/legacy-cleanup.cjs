// Mock tests for the legacy-cleanup migration pure logic in
// cloud-sync-fedb-v1.js. Extracts the shipped pure helpers; no Firebase,
// DOM, records or settings are touched.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '..', 'cloud-sync-fedb-v1.js'), 'utf8');

function extract(startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  const b = src.indexOf(endMarker, a);
  assert(a >= 0 && b > a, `extract ${startMarker}`);
  return src.slice(a, b);
}

const code = [
  extract('function stable(v){', 'function normalizeDefinition('),
  extract('function lcNormName(', '// ---- stage A:'),
].join('\n');

const copy = x => JSON.parse(JSON.stringify(x));
eval(code);

const fedbRow = (id, name, equipments, primaryMuscles) =>
  ({ id, name, equipments, primaryMuscles, externalSource: { provider: 'Free Exercise DB', id: id.slice(5) } });

// 1. Matching: exact zh name + equipment/muscle agreement = clear.
let r = lcSuggestMatches(
  { id: 'excel-41', name: '槓鈴深蹲', equipments: ['槓鈴'], primaryMuscles: ['quads'] },
  [fedbRow('fedb-Barbell_Squat', 'Barbell Squat', ['槓鈴'], ['quads']),
   fedbRow('fedb-Leg_Press', 'Leg Press', ['器械'], ['quads'])],
  { Barbell_Squat: { zh: '槓鈴深蹲' }, Leg_Press: { zh: '腿推' } });
assert.strictEqual(r.confidence, 'clear');
assert.strictEqual(r.candidates[0].id, 'fedb-Barbell_Squat');

// 2. Matching: unrelated name/equipment/muscle = none (keep, never force).
r = lcSuggestMatches(
  { id: 'excel-36', name: '戰繩', equipments: ['其他'], primaryMuscles: ['shoulders'] },
  [fedbRow('fedb-Barbell_Squat', 'Barbell Squat', ['槓鈴'], ['quads'])],
  { Barbell_Squat: { zh: '槓鈴深蹲' } });
assert.strictEqual(r.confidence, 'none');

// 3. History merge: both sides kept, exact duplicates deduped, date sorted.
const merged = lcMergeHistory(
  [{ date: '2026-12-02', content: '60kg 5x5' }, { date: '2026-12-01', content: '50kg' }],
  [{ date: '2026-12-01', content: '50kg' }, { date: '2026-12-03', content: '65kg' }]);
assert.deepStrictEqual(merged.map(x => x.date), ['2026-12-01', '2026-12-02', '2026-12-03']);
assert.strictEqual(merged.length, 3);

// 4. Full migration: records merge, list remap, gallery move,
//    edited personal definition carried to target override.
const state = {
  records: new Map([
    ['excel-41', [{ date: '2026-12-01', content: '50kg' }]],
    ['fedb-Barbell_Squat', [{ date: '2026-12-02', content: '60kg' }]],
  ]),
  personal: new Map([['excel-41', { id: 'excel-41', name: '她改的深蹲', primaryMuscles: ['quads'] }]]),
  galleries: new Map([['excel-41', { images: [{ id: 'a', url: 'https://x/a.webp' }], cover: 'personal:a', hiddenSystem: [] }]]),
  lists: [{ id: 'l1', name: '腿', icon: 'leg', exerciseIds: ['excel-41', 'fedb-Barbell_Squat', 'excel-99'] }],
  folderOrder: ['l1'],
};
const mappings = [
  { fromId: 'excel-41', toId: 'fedb-Barbell_Squat', action: 'migrate' },
  { fromId: 'excel-36', action: 'keep' },
];
let out = lcComputeMigration(state, mappings);
assert.strictEqual(out.writes.records['fedb-Barbell_Squat'].history.length, 2);
assert.strictEqual(out.writes.records['excel-41'], null);
assert.deepStrictEqual(out.writes.lists[0].exerciseIds, ['fedb-Barbell_Squat', 'excel-99']);
assert.strictEqual(out.writes.galleries['fedb-Barbell_Squat'].cover, 'personal:a');
assert.strictEqual(out.writes.galleries['excel-41'], null);
assert.strictEqual(out.writes.personal['fedb-Barbell_Squat'].name, '她改的深蹲');
assert.strictEqual(out.writes.personal['excel-41'], null);
assert.deepStrictEqual(out.report.kept, ['excel-36']);
assert.strictEqual(out.report.recordEntries, 1);

// 5. Gallery conflict: target wins, old reported (kept in backup).
const conflict = lcComputeMigration({
  records: new Map(), personal: new Map(),
  galleries: new Map([
    ['excel-41', { images: [{ id: 'a', url: 'https://x/a.webp' }], cover: '', hiddenSystem: [] }],
    ['fedb-Barbell_Squat', { images: [{ id: 'b', url: 'https://x/b.webp' }], cover: '', hiddenSystem: [] }],
  ]),
  lists: [], folderOrder: [],
}, mappings);
assert.strictEqual(conflict.writes.galleries['fedb-Barbell_Squat'], undefined);
assert(conflict.report.skipped.some(s => s.reason === 'gallery-conflict-kept-target'));

// 6. Both personal definitions edited: keep both, never discard hers.
const both = lcComputeMigration({
  records: new Map(),
  personal: new Map([
    ['excel-41', { id: 'excel-41', name: '舊版修改' }],
    ['fedb-Barbell_Squat', { id: 'fedb-Barbell_Squat', name: '新版修改' }],
  ]),
  galleries: new Map(), lists: [], folderOrder: [],
}, mappings);
assert.strictEqual(both.writes.personal['excel-41'], undefined);
assert(both.report.skipped.some(s => s.reason === 'personal-definition-kept-both'));

// 7. Hidden marker is not carried to the public replacement.
const hidden = lcComputeMigration({
  records: new Map([['excel-41', [{ date: '2026-12-01', content: '50kg' }]]]),
  personal: new Map([['excel-41', { id: 'excel-41', _cfitHidden: true }]]),
  galleries: new Map(), lists: [], folderOrder: [],
}, mappings);
assert.strictEqual(hidden.writes.personal['excel-41'], null);
assert.strictEqual(hidden.writes.personal['fedb-Barbell_Squat'], undefined);
assert.strictEqual(hidden.writes.records['fedb-Barbell_Squat'].history.length, 1);

// 8. Idempotent rerun on post-migration state: no record/list writes.
const after = {
  records: new Map([['fedb-Barbell_Squat', out.writes.records['fedb-Barbell_Squat'].history]]),
  personal: new Map([['fedb-Barbell_Squat', out.writes.personal['fedb-Barbell_Squat']]]),
  galleries: new Map([['fedb-Barbell_Squat', out.writes.galleries['fedb-Barbell_Squat']]]),
  lists: out.writes.lists, folderOrder: ['l1'],
};
const rerun = lcComputeMigration(after, mappings);
assert.deepStrictEqual(rerun.writes.records, {});
assert.strictEqual(rerun.writes.lists, null);
assert.deepStrictEqual(rerun.writes.galleries, {});
assert.strictEqual(rerun.report.recordEntries, 0);

// 9. Backup payload captures originals for every mapped id (both sides).
const backup = lcBackupPayload(state, mappings, 'legacy-cleanup-v1');
assert.strictEqual(backup.records['excel-41'].history.length, 1);
assert.strictEqual(backup.records['fedb-Barbell_Squat'].history.length, 1);
assert.strictEqual(backup.personal['excel-41'].name, '她改的深蹲');
assert.strictEqual(backup.galleries['excel-41'].cover, 'personal:a');
assert.strictEqual(backup.lists[0].exerciseIds[0], 'excel-41');

// 10. No-target mapping is skipped, data untouched.
const noTarget = lcComputeMigration(state, [{ fromId: 'excel-41', action: 'migrate' }]);
assert.deepStrictEqual(noTarget.writes.records, {});
assert(noTarget.report.skipped.some(s => s.reason === 'no-target'));

console.log('legacy-cleanup tests PASS');
