'use strict';
// VVIP identity + quota tests. Extracts the shipped identity/quota helpers
// from cloud-sync-fedb-v1.js with stubbed session state; no Firebase, DOM or
// production data is touched. Run: node tests/vvip-quota.cjs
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
const galleryLimit = grab('const galleryLimit=', '\n');
const routineLimit = grab('const routineLimit=', '\n');
const normalizeGallery = grab('function normalizeGallery(data){', '\nfunction thumbnailListener');

const api = new Function('window', 'safeThumbnail', `
  let user=null, isAdmin=false, adminManage=false;
  ${identity}
  ${galleryLimit}
  ${routineLimit}
  ${normalizeGallery}
  return {
    set(state){ user=state.user??null; isAdmin=!!state.isAdmin; adminManage=!!state.adminManage;
      authenticatedUser=state.authenticatedUser??null; memberVip=!!state.memberVip; memberVvip=!!state.memberVvip; },
    accountMode, exerciseLimit, routineLimit, listLimit, galleryLimit, canManagePublic,
    verifiedTier, normalizeGallery, vipIdentityDigests, vvipIdentityDigests,
  };
`)({ FIREBASE_ADMIN_EMAIL: 'owner@example.test' }, x => x || '');

const owner = { uid: 'owner', email: 'owner@example.test', emailVerified: true, providerData: [{ providerId: 'google.com' }] };
const member = { uid: 'member', email: 'member@example.test', emailVerified: true, providerData: [{ providerId: 'google.com' }] };
const check = (state, mode, limits) => {
  api.set(state);
  assert.equal(api.accountMode(), mode, mode);
  assert.deepEqual([api.exerciseLimit(), api.routineLimit(), api.listLimit(), api.galleryLimit()], limits, mode + ' quotas');
};

// Guest / member / VIP / VVIP quotas (guideline 2.2).
check({}, 'guest', [20, 5, 5, 5]);
check({ user: member, authenticatedUser: member }, 'member', [20, 5, 5, 5]);
check({ user: member, authenticatedUser: member, memberVip: true }, 'vip', [100, 25, 25, 10]);
check({ user: member, authenticatedUser: member, memberVvip: true }, 'vvip', [Infinity, Infinity, Infinity, 10]);
// Owner daily is VVIP with the owner image exemption; admin mode is separate.
check({ user: owner, authenticatedUser: owner, isAdmin: true }, 'vvip', [Infinity, Infinity, Infinity, Infinity]);
assert.equal(api.canManagePublic(), false, 'owner daily cannot manage public');
check({ user: owner, authenticatedUser: owner, isAdmin: true, adminManage: true }, 'admin', [Infinity, Infinity, Infinity, Infinity]);
assert.equal(api.canManagePublic(), true, 'owner admin manages public');

// Designated member digest lives in the VVIP set; VIP set is empty for now.
assert.equal(api.vvipIdentityDigests.size, 1);
assert.equal(api.vipIdentityDigests.size, 0);

(async () => {
  // Unknown verified Google account gets no tier; unverified gets none either.
  assert.equal(await api.verifiedTier(member), null);
  assert.equal(await api.verifiedTier({ ...member, emailVerified: false }), null);
  assert.equal(await api.verifiedTier(null), null);

  // Existing over-limit images are preserved, never truncated by normalize.
  api.set({ user: member, authenticatedUser: member });
  const images = Array.from({ length: 8 }, (_, i) => ({ id: 'img' + i, url: 'https://example.test/' + i + '.jpg' }));
  assert.equal(api.normalizeGallery({ images, cover: '', hiddenSystem: [] }).images.length, 8);

  // No identity preview remains; owner switcher is VVIP/admin only.
  assert(!cloud.includes('previewMode'), 'previewMode removed');
  assert(cloud.includes("['vvip','admin'].includes(mode)"), 'setAccountMode guard');
  assert(index.includes('<option value="vvip">VVIP 會員</option><option value="admin">管理員</option>'), 'switcher options');
  assert(!index.includes('<option value="guest">'), 'no guest preview option');
  assert(index.includes("setAccountMode('vvip')"), 'admin exit returns to VVIP');

  console.log('vvip-quota tests: PASS (guest/member/VIP/VVIP/owner/admin quotas, tier guard, over-limit images, switcher)');
})().catch(e => { console.error(e); process.exit(1); });

// VIP granted by UID (owner-designated account), VVIP still takes precedence
{
  const fs = require('fs'), path = require('path');
  const cloud = fs.readFileSync(path.resolve(__dirname, '../cloud-sync-fedb-v1.js'), 'utf8');
  assert.match(cloud, /vipUids=new Set\(\['vFew2PCQf8Q45GIO27QPs3PC4w92'\]\)/);
  assert.match(cloud, /vvipIdentityDigests\.has\(hex\)\?'vvip':vipIdentityDigests\.has\(hex\)\|\|vipUids\.has\(u\.uid\)\?'vip':null/);
}
