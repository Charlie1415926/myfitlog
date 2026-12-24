// Mock tests for the admin A-class duplicate migration (16 fixed mappings)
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
  extract('const ADM_DUP16_VERSION', 'async function admReadState('),
].join('\n').replace(/^const ADM_/gm, 'var ADM_');
const copy = x => JSON.parse(JSON.stringify(x));
eval(code);

assert.strictEqual(ADM_DUP16_MAPPINGS.length, 16);
const staticRows = new Map();
for (const m of ADM_DUP16_MAPPINGS) {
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
let out = admComputeMigration(state, ADM_DUP16_MAPPINGS, staticRows);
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
out = admComputeMigration(state, ADM_DUP16_MAPPINGS, staticRows);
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
out = admComputeMigration(state, ADM_DUP16_MAPPINGS, staticRows);
assert.strictEqual(out.writes.personal['fedb-Reverse_Crunch'], undefined);
assert.strictEqual(out.writes.personal['excel-16'], undefined);
assert(out.report.conflicts.some(c => c.id === 'excel-16' && c.reason === 'personal-override-kept-target'));

// 4. Thumbnail move and gallery conflict (target wins, old kept + reported).
state = emptyState();
state.galleries.set('excel-36', { images: [{ id: 'a', url: 'https://x/a.webp' }], cover: 'personal:a', hiddenSystem: [] });
state.galleries.set('excel-80', { images: [{ id: 'b', url: 'https://x/b.webp' }], cover: 'personal:b', hiddenSystem: [] });
state.galleries.set('fedb-Pushups', { images: [{ id: 'c', url: 'https://x/c.webp' }], cover: 'personal:c', hiddenSystem: [] });
out = admComputeMigration(state, ADM_DUP16_MAPPINGS, staticRows);
assert.strictEqual(out.writes.galleries['fedb-Battling_Ropes'].cover, 'personal:a');
assert.strictEqual(out.writes.galleries['excel-36'], null);
assert.strictEqual(out.writes.galleries['fedb-Pushups'], undefined);
assert.strictEqual(out.writes.galleries['excel-80'], undefined);
assert(out.report.conflicts.some(c => c.reason === 'gallery-conflict-kept-target'));

// 5. Hidden marker not carried; static text still preserved.
state = emptyState();
state.personal.set('excel-6', { id: 'excel-6', _cfitHidden: true });
out = admComputeMigration(state, ADM_DUP16_MAPPINGS, staticRows);
assert.strictEqual(out.writes.personal['excel-6'], null);
assert.strictEqual(out.writes.personal['fedb-Decline_Reverse_Crunch'].description, '我的說明 excel-6');
assert.strictEqual(out.writes.personal['fedb-Decline_Reverse_Crunch']._cfitHidden, undefined);

// 6. Idempotent rerun on post-migration state: no record/list/gallery
//    writes, content already in place.
state = emptyState();
state.records.set('excel-80', [{ date: '2026-12-01', content: '15下' }]);
state.galleries.set('excel-80', { images: [{ id: 'b', url: 'https://x/b.webp' }], cover: 'personal:b', hiddenSystem: [] });
state.lists = [{ id: 'l1', name: '推', icon: 'arm', exerciseIds: ['excel-80'] }];
const first = admComputeMigration(state, ADM_DUP16_MAPPINGS, staticRows);
const after = emptyState();
after.records.set('fedb-Pushups', first.writes.records['fedb-Pushups'].history);
after.galleries.set('fedb-Pushups', first.writes.galleries['fedb-Pushups']);
for (const [id, v] of Object.entries(first.writes.personal)) if (v) after.personal.set(id, v);
after.lists = first.writes.lists;
const rerun = admComputeMigration(after, ADM_DUP16_MAPPINGS, staticRows);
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
      { planVersion: ADM_DUP16_VERSION }),
    /denied/);
  await assert.rejects(
    admBackupFirst({ read: async () => null, write: async () => { writes++; } },
      { planVersion: ADM_DUP16_VERSION }),
    /備份寫入未確認/);
  const kept = await admBackupFirst(
    { read: async () => ({ planVersion: ADM_DUP16_VERSION }), write: async () => { writes++; } },
    { planVersion: ADM_DUP16_VERSION });
  assert.strictEqual(kept.created, false);
  await assert.rejects(
    admBackupFirst({ read: async () => null, write: async () => { writes++; } },
      { planVersion: ADM_DUP16_VERSION, blob: 'x'.repeat(960000) }),
    /備份資料過大/);
  let stored = null;
  const made = await admBackupFirst(
    { read: async () => stored, write: async p => { stored = p; } },
    { planVersion: ADM_DUP16_VERSION });
  assert.strictEqual(made.created, true);

  // 8. Already ran the 13 version, now run 16: the 13 show 0 records /
//    content already in place and produce no writes; only the 3 new
//    B-class mappings migrate.
state = emptyState();
for (const m of ADM_DUP16_MAPPINGS.slice(0, 13)) {
  state.records.set(m.toId, [{ date: '2026-12-01', content: 'old ' + m.fromId }]);
  state.personal.set(m.toId, { id: m.toId, description: '我的說明 ' + m.fromId, videoUrl: 'https://video/' + m.fromId });
}
for (const m of ADM_DUP16_MAPPINGS.slice(13)) {
  state.records.set(m.fromId, [{ date: '2026-12-05', content: '100kgx5', note: m.fromName }]);
}
state.galleries.set('excel-56', { images: [{ id: 'sq', url: 'https://x/sq.webp' }], cover: 'personal:sq', hiddenSystem: [] });
out = admComputeMigration(state, ADM_DUP16_MAPPINGS, staticRows);
for (const r of out.report.rows.slice(0, 13)) {
  assert.strictEqual(r.records, 0, r.fromId);
  assert.strictEqual(r.content, 'already', r.fromId);
}
for (const r of out.report.rows.slice(13)) assert.strictEqual(r.records, 1, r.fromId);
assert.strictEqual(out.report.recordEntries, 3);
assert.deepStrictEqual(Object.keys(out.writes.records).sort(),
  ['excel-56', 'excel-59', 'excel-62',
   'fedb-Dumbbell_Lunges', 'fedb-Incline_Dumbbell_Curl', 'fedb-Incline_Dumbbell_Press']);
assert.strictEqual(out.writes.records['fedb-Dumbbell_Lunges'].history[0].note, '雙手持啞鈴弓箭步行走');
assert.strictEqual(out.writes.galleries['fedb-Dumbbell_Lunges'].cover, 'personal:sq');
assert.strictEqual(out.writes.personal['fedb-Incline_Dumbbell_Curl'].description, '我的說明 excel-62');
assert.strictEqual(out.writes.lists, null);
// Rerunning the full 16 on the result is a no-op.
const after16 = emptyState();
for (const [id, h] of state.records) after16.records.set(id, h);
for (const [id, v] of Object.entries(out.writes.records)) {
  if (v) after16.records.set(id, v.history); else after16.records.delete(id);
}
for (const [id, d] of state.personal) after16.personal.set(id, d);
for (const [id, v] of Object.entries(out.writes.personal)) {
  if (v) after16.personal.set(id, v); else after16.personal.delete(id);
}
after16.galleries.set('fedb-Dumbbell_Lunges', out.writes.galleries['fedb-Dumbbell_Lunges']);
const rerun16 = admComputeMigration(after16, ADM_DUP16_MAPPINGS, staticRows);
assert.deepStrictEqual(rerun16.writes.records, {});
assert.deepStrictEqual(rerun16.writes.personal, {});
assert.deepStrictEqual(rerun16.writes.galleries, {});
assert.strictEqual(rerun16.report.recordEntries, 0);

// 9. Backup payload captures both sides for all 16 mappings.
  state = emptyState();
  state.records.set('excel-80', [{ date: '2026-12-01', content: '15下' }]);
  state.personal.set('excel-80', { id: 'excel-80', description: 'd' });
  const backup = lcBackupPayload(state, ADM_DUP16_MAPPINGS, ADM_DUP16_VERSION);
  assert.strictEqual(backup.planVersion, 'admin-dup16-v1');
  assert.strictEqual(backup.records['excel-80'].history.length, 1);
  assert.strictEqual(backup.personal['excel-80'].description, 'd');


  // 10. Public catalog thumbnail sync: cover picked, no-thumbnail untouched,
  //     already/missing detected, failure isolated, rerun idempotent.
  state = emptyState();
  state.galleries.set('excel-80', { images: [{ id: 'a', url: 'https://x/a.webp' }, { id: 'b', url: 'https://x/b.webp' }], cover: 'personal:b', hiddenSystem: [] });
  state.galleries.set('excel-36', { images: [{ id: 'c', url: 'https://x/c.webp' }], cover: '', hiddenSystem: [] });
  state.backupGalleries = new Map([['excel-16', { images: [{ id: 'd', url: 'https://x/d.webp' }], cover: 'personal:d', hiddenSystem: [] }]]);
  const publicDocs = new Map(ADM_DUP16_MAPPINGS.map(m => [m.toId, { exists: true, thumbnailUrl: '' }]));
  publicDocs.set('fedb-Pushups', { exists: true, thumbnailUrl: 'https://x/old-pushup.webp' });
  publicDocs.set('fedb-Battling_Ropes', { exists: true, thumbnailUrl: 'https://x/c.webp' });
  publicDocs.set('fedb-Reverse_Crunch', { exists: false, thumbnailUrl: '' });
  const plan = admPublicThumbPlan(state, ADM_DUP16_MAPPINGS, publicDocs);
  const byFrom = Object.fromEntries(plan.map(r => [r.fromId, r]));
  assert.strictEqual(byFrom['excel-80'].action, 'update');
  assert.strictEqual(byFrom['excel-80'].url, 'https://x/b.webp'); // cover wins
  assert.strictEqual(byFrom['excel-80'].previousPresent, true);
  assert.strictEqual(byFrom['excel-36'].action, 'already');
  assert.strictEqual(byFrom['excel-16'].action, 'missing'); // backup gallery found, doc absent
  assert.strictEqual(byFrom['excel-16'].url, 'https://x/d.webp');
  assert.strictEqual(byFrom['excel-41'].action, 'none'); // no thumbnail: public untouched
  // Mock public store: backup original before patch, only thumbnailUrl set.
  const store = new Map([['fedb-Pushups', { name: 'Pushups', thumbnailUrl: 'https://x/old-pushup.webp', primaryMuscles: ['chest'] }]]);
  const thumbBackups = new Map();
  let failOnce = true;
  const io = { update: async row => {
    if (row.toId === 'fedb-Pushups' && failOnce) { failOnce = false; throw Error('permission-denied'); }
    const doc = store.get(row.toId);
    if (!doc) return 'missing';
    if (!thumbBackups.has(row.toId)) thumbBackups.set(row.toId, doc.thumbnailUrl || null);
    if (doc.thumbnailUrl === row.url) return 'already';
    doc.thumbnailUrl = row.url;
    return 'updated';
  }};
  let results = await admUpdatePublicThumbs(plan, io);
  const resByFrom = Object.fromEntries(results.map(r => [r.fromId, r]));
  assert.strictEqual(resByFrom['excel-80'].action, 'failed'); // isolated failure
  assert.strictEqual(resByFrom['excel-36'].action, 'already');
  assert.strictEqual(resByFrom['excel-16'].action, 'missing');
  assert.strictEqual(resByFrom['excel-41'].action, 'none');
  // Rerun after failure: updates, original backed up, other fields intact.
  results = await admUpdatePublicThumbs(plan, io);
  assert.strictEqual(Object.fromEntries(results.map(r => [r.fromId, r]))['excel-80'].action, 'updated');
  assert.strictEqual(thumbBackups.get('fedb-Pushups'), 'https://x/old-pushup.webp');
  assert.strictEqual(store.get('fedb-Pushups').thumbnailUrl, 'https://x/b.webp');
  assert.deepStrictEqual(store.get('fedb-Pushups').primaryMuscles, ['chest']);
  // Rerun again with fresh plan: already, no writes needed.
  publicDocs.set('fedb-Pushups', { exists: true, thumbnailUrl: 'https://x/b.webp' });
  const plan2 = admPublicThumbPlan(state, ADM_DUP16_MAPPINGS, publicDocs);
  assert.strictEqual(plan2.find(r => r.fromId === 'excel-80').action, 'already');
  results = await admUpdatePublicThumbs(plan2, io);
  assert.strictEqual(results.find(r => r.fromId === 'excel-80').action, 'already');
  assert.strictEqual(thumbBackups.get('fedb-Pushups'), 'https://x/old-pushup.webp'); // never overwritten

  console.log('admin-dup16 tests PASS');
})().catch(e => { console.error(e); process.exit(1); });
