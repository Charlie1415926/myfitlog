// Mock tests for private member sharing merge logic in cloud-sync-fedb-v1.js.
// Extracts the pure catalog-merge functions and runs them with stubbed state;
// no Firebase, DOM, records or settings are touched.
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

// Pull the real implementations out of the shipped file.
const code = [
  extract('function stable(v){', 'function getOverlayManifest()'),
  extract('function customIds(', 'function customCount('),
].join('\n').replace('let memberShared=new Map();','');

// Stubbed environment the extracted code closes over.
let user = { uid: 'member' }, isAdmin = false, overlayMode = true, quotaBase = null;
let personal = new Map(), pendingPersonal = new Map(), records = new Map(), pendingRecords = new Map();
let memberShared = new Map();
let exerciseLists = [], thumbnailOverrides = new Map(), localData = null, shared = new Map();
const copy = x => JSON.parse(JSON.stringify(x));
function withoutHistory(e) { const out = copy(e); delete out.history; delete out.rpe; return out; }
function merged(base, pending) { const out = new Map(base); for (const [id, v] of pending) { if (v === null) out.delete(id); else out.set(id, v); } return out; }
const ownerWorkspace = () => isAdmin && Boolean(user);
const ownerPublicBase = () => new Map();
global.window = { StrengthApp: { normalizeCatalogExercise: e => e } };

eval(code);

const fedb = { id: 'fedb-Squat', name: 'Squat', externalSource: { provider: 'Free Exercise DB' } };
const sharedRow = { id: 'excel-41', name: '槓鈴深蹲（管理員版）', primaryMuscles: ['quads'] };
const staticLegacy = { id: 'excel-41', name: '槓鈴深蹲', primaryMuscles: ['quads'] };
const overlayBase = new Map([[fedb.id, fedb], [staticLegacy.id, staticLegacy]]);
memberShared = new Map([[sharedRow.id, sharedRow]]);

// 1. Overlay member sees the shared definition (admin version wins over static).
let catalog = effectivePersonalCatalog();
assert.strictEqual(catalog.get('excel-41').name, '槓鈴深蹲（管理員版）');
assert(catalog.has('fedb-Squat'));

// 2. Her own edit wins over the shared definition.
personal = new Map([['excel-41', { id: 'excel-41', name: '我的深蹲', primaryMuscles: ['quads'] }]]);
catalog = effectivePersonalCatalog();
assert.strictEqual(catalog.get('excel-41').name, '我的深蹲');

// 3. Her hidden marker keeps it hidden.
personal = new Map([['excel-41', { id: 'excel-41', _cfitHidden: true }]]);
catalog = effectivePersonalCatalog();
assert(!catalog.has('excel-41'));

// 4. Shared exercises do not count toward her custom quota / created list.
personal = new Map();
quotaBase = overlayBase;
assert.deepStrictEqual(customIds(effectivePersonalCatalog()), []);

// 5. Snapshot-v2 member: shared definition is added to her independent copy.
overlayMode = false;
personal = new Map([[fedb.id, fedb]]);
catalog = effectivePersonalCatalog();
assert.strictEqual(catalog.get('excel-41').name, '槓鈴深蹲（管理員版）');

// 6. Snapshot: unmodified inherited copy yields to the shared update,
//    but her edited copy wins, and a hidden marker stays hidden.
personal = new Map([[fedb.id, fedb], ['excel-41', staticLegacy]]);
assert.strictEqual(effectivePersonalCatalog().get('excel-41').name, '槓鈴深蹲（管理員版）');
personal = new Map([[fedb.id, fedb], ['excel-41', { id: 'excel-41', name: '她改的', primaryMuscles: ['glutes'] }]]);
assert.strictEqual(effectivePersonalCatalog().get('excel-41').name, '她改的');
personal = new Map([[fedb.id, fedb], ['excel-41', { id: 'excel-41', _cfitHidden: true }]]);
assert(!effectivePersonalCatalog().has('excel-41'));

// 7. Guest / no shared data: nothing extra appears (listener never runs
//    for guests, so memberShared stays empty in that session).
memberShared = new Map();
overlayMode = true;
personal = new Map();
catalog = effectivePersonalCatalog();
assert(!catalog.has('excel-41')); // unreferenced legacy stays hidden as before
assert(catalog.has('fedb-Squat'));

// 8. Records are never part of the merge: catalog rows carry no history
//    and the merge does not mutate the records map.
records = new Map([['excel-41', [{ date: '2026-12-24', sets: [] }]]]);
memberShared = new Map([[sharedRow.id, sharedRow]]);
catalog = effectivePersonalCatalog();
assert.strictEqual(catalog.get('excel-41').history, undefined);
assert.strictEqual(records.get('excel-41').length, 1);

console.log('member-sharing merge tests: PASS (8 cases)');
