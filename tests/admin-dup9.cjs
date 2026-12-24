// Mock tests for the admin A-class duplicate migration (9 fixed mappings)
// pure logic in cloud-sync-fedb-v1.js. Extracts the shipped helpers; no
// Firebase, DOM, records or settings are touched.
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
  extract('function lcHistoryKey(', '// ---- stage A:'),
  extract('const ADM_DUP9_VERSION', 'async function admReadState('),
].join('\n').replace(/^const ADM_/gm, 'var ADM_');
const copy = x => JSON.parse(JSON.stringify(x));
eval(code);

assert.strictEqual(ADM_DUP9_MAPPINGS.length, 9);
const staticRows = new Map();
for (const m of ADM_DUP9_MAPPINGS) {
  staticRows.set(m.fromId, { id: m.fromId, name: m.fromName, description: '我的說明 ' + m.fromId, videoUrl: 'https://video/' + m.fromId });
  staticRows.set(m.toId, { id: m.toId, name: m.toName, description: 'public text', videoUrl: '', externalSource: { provider: 'Free Exercise DB', id: m.toId.slice(5) } });
}
const emptyState = () => ({ records: new Map(), personal: new Map(), galleries: new Map(), lists: [], folderOrder: [] });

// 1. Records merge verbatim: content untouched, date sorted, exact dedupe.
let state = emptyState();
state.records.set('excel-80', [
  { date: '2026-12-02', content: '20下x3', note: '握把' },
  { date: '2026-12-01', content: '15下' }]);
state.records.set('fedb-Pushups', [
  { date: '2026-12-01', content: '15下' },
  { date: '2026-12-03', content: '25下' }]);
state.lists = [{ id: 'l1', name: '推', icon: 'arm', exerciseIds: ['excel-80', 'fedb-Pushups'] }];
let out = admComputeMigration(state, ADM_DUP9_MAPPINGS, staticRows);
const hist = out.writes.records['fedb-Pushups'].history;
assert.deepStrictEqual(hist.map(x => x.date), ['2026-12-01', '2026-12-02', '2026-12-03']);
assert.strictEqual(hist[1].note, '握把');
assert.strictEqual(out.writes.records['excel-80'], null);
assert.deepStrictEqual(out.writes.lists[0].exerciseIds, ['fedb-Pushups']);
const row80 = out.report.rows.find(r => r.fromId === 'excel-80');
assert.strictEqual(row80.records, 2);
assert.strictEqual(row80.deduped, 1);

// 2. Description/video carried into a personal override of the public row;
//    public name/externalSource preserved, source personal copy removed.
state = emptyState();
state.personal.set('excel-16', { id: 'excel-16', name: '反向捲腹', description: '我打的內容', videoUrl: 'https://v/1' });
out = admComputeMigration(state, ADM_DUP9_MAPPINGS, staticRows);
const ov = out.writes.personal['fedb-Reverse_Crunch'];
assert.strictEqual(ov.description, '我打的內容');
assert.strictEqual(ov.videoUrl, 'https://v/1');
assert.strictEqual(ov.externalSource.provider, 'Free Exercise DB');
assert.strictEqual(out.writes.personal['excel-16'], null);
assert.strictEqual(out.report.rows.find(r => r.fromId === 'excel-16').content, 'moved');
// Rows without a personal copy still carry the static legacy text.
assert.strictEqual(out.writes.personal['fedb-Battling_Ropes'].description, '我的說明 excel-36');

// 3. Existing target override: never overwritten, conflict reported,
//    source personal copy kept.
state = emptyState();
state.personal.set('excel-16', { id: 'excel-16', description: '舊說明', videoUrl: '' });
state.personal.set('fedb-Reverse_Crunch', { id: 'fedb-Reverse_Crunch', description: '已改的公用版', videoUrl: '' });
out = admComputeMigration(state, ADM_DUP9_MAPPINGS, staticRows);
assert.strictEqual(out.writes.personal['fedb-Reverse_Crunch'], undefined);
assert.strictEqual(out.writes.personal['excel-16'], undefined);
assert(out.report.conflicts.some(c => c.id === 'excel-16' && c.reason === 'personal-override-kept-target'));

// 4. Thumbnail move and gallery conflict (target wins, old kept + reported).
state = emptyState();
state.galleries.set('excel-36', { images: [{ id: 'a', url: 'https://x/a.webp' }], cover: 'personal:a', hiddenSystem: [] });
state.galleries.set('excel-80', { images: [{ id: 'b', url: 'https://x/b.webp' }], cover: 'personal:b', hiddenSystem: [] });
state.galleries.set('fedb-Pushups', { images: [{ id: 'c', url: 'https://x/c.webp' }], cover: 'personal:c', hiddenSystem: [] });
out = admComputeMigration(state, ADM_DUP9_MAPPINGS, staticRows);
assert.strictEqual(out.writes.galleries['fedb-Battling_Ropes'].cover, 'personal:a');
assert.strictEqual(out.writes.galleries['excel-36'], null);
assert.strictEqual(out.writes.galleries['fedb-Pushups'], undefined);
assert.strictEqual(out.writes.galleries['excel-80'], undefined);
assert(out.report.conflicts.some(c => c.reason === 'gallery-conflict-kept-target'));

// 5. Hidden marker not carried; static text still preserved.
state = emptyState();
state.personal.set('excel-6', { id: 'excel-6', _cfitHidden: true });
out = admComputeMigration(state, ADM_DUP9_MAPPINGS, staticRows);
assert.strictEqual(out.writes.personal['excel-6'], null);
assert.strictEqual(out.writes.personal['fedb-Decline_Reverse_Crunch'].description, '我的說明 excel-6');
assert.strictEqual(out.writes.personal['fedb-Decline_Reverse_Crunch']._cfitHidden, undefined);

// 6. Idempotent rerun on post-migration state: no record/list/gallery
//    writes, content already in place.
state = emptyState();
state.records.set('excel-80', [{ date: '2026-12-01', content: '15下' }]);
state.galleries.set('excel-80', { images: [{ id: 'b', url: 'https://x/b.webp' }], cover: 'personal:b', hiddenSystem: [] });
state.lists = [{ id: 'l1', name: '推', icon: 'arm', exerciseIds: ['excel-80'] }];
const first = admComputeMigration(state, ADM_DUP9_MAPPINGS, staticRows);
const after = emptyState();
after.records.set('fedb-Pushups', first.writes.records['fedb-Pushups'].history);
after.galleries.set('fedb-Pushups', first.writes.galleries['fedb-Pushups']);
for (const [id, v] of Object.entries(first.writes.personal)) if (v) after.personal.set(id, v);
after.lists = first.writes.lists;
const rerun = admComputeMigration(after, ADM_DUP9_MAPPINGS, staticRows);
assert.deepStrictEqual(rerun.writes.records, {});
assert.strictEqual(rerun.writes.lists, null);
assert.deepStrictEqual(rerun.writes.galleries, {});
assert.deepStrictEqual(rerun.writes.personal, {});
assert.strictEqual(rerun.report.recordEntries, 0);
assert.strictEqual(rerun.report.rows.find(r => r.fromId === 'excel-80').content, 'already');

// 7. Backup-first: failure aborts before any write; existing backup is
//    never overwritten; oversized payload aborts.
(async () => {
  let writes = 0;
  await assert.rejects(
    admBackupFirst({ read: async () => null, write: async () => { writes++; throw Error('denied'); } },
      { planVersion: ADM_DUP9_VERSION }),
    /denied/);
  await assert.rejects(
    admBackupFirst({ read: async () => null, write: async () => { writes++; } },
      { planVersion: ADM_DUP9_VERSION }),
    /備份寫入未確認/);
  const kept = await admBackupFirst(
    { read: async () => ({ planVersion: ADM_DUP9_VERSION }), write: async () => { writes++; } },
    { planVersion: ADM_DUP9_VERSION });
  assert.strictEqual(kept.created, false);
  await assert.rejects(
    admBackupFirst({ read: async () => null, write: async () => { writes++; } },
      { planVersion: ADM_DUP9_VERSION, blob: 'x'.repeat(960000) }),
    /備份資料過大/);
  let stored = null;
  const made = await admBackupFirst(
    { read: async () => stored, write: async p => { stored = p; } },
    { planVersion: ADM_DUP9_VERSION });
  assert.strictEqual(made.created, true);

  // 8. Backup payload captures both sides for all 9 mappings.
  state = emptyState();
  state.records.set('excel-80', [{ date: '2026-12-01', content: '15下' }]);
  state.personal.set('excel-80', { id: 'excel-80', description: 'd' });
  const backup = lcBackupPayload(state, ADM_DUP9_MAPPINGS, ADM_DUP9_VERSION);
  assert.strictEqual(backup.planVersion, 'admin-dup9-v1');
  assert.strictEqual(backup.records['excel-80'].history.length, 1);
  assert.strictEqual(backup.personal['excel-80'].description, 'd');

  console.log('admin-dup9 tests PASS');
})().catch(e => { console.error(e); process.exit(1); });
