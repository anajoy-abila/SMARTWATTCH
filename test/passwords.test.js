const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, verifyPassword, legacyHash } = require('../services/passwords');

test('new hashes are salted scrypt and verify correctly', () => {
  const a = hashPassword('Sample#Pass1');
  const b = hashPassword('Sample#Pass1');
  assert.match(a, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.notEqual(a, b, 'same password must give different hashes');
  assert.deepEqual(verifyPassword('Sample#Pass1', a), { ok: true, needsUpgrade: false });
  assert.equal(verifyPassword('Wrong#Pass1', a).ok, false);
});

test('old SHA-512 hashes still sign in once and are flagged for upgrade', () => {
  const old = legacyHash('Sample#Pass1', 'custom_secret');
  assert.deepEqual(verifyPassword('Sample#Pass1', old, 'custom_secret'), { ok: true, needsUpgrade: true });
  assert.equal(verifyPassword('Wrong#Pass1', old, 'custom_secret').ok, false);
});

test('the seeded admin hash (default secret) is accepted even with a custom secret', () => {
  const seeded = legacyHash('Sample#Pass1', 'smartwattch_secret_key_2026');
  assert.equal(verifyPassword('Sample#Pass1', seeded, 'custom_secret').ok, true);
});

test('rejects empty or malformed input', () => {
  assert.equal(verifyPassword('', hashPassword('x')).ok, false);
  assert.equal(verifyPassword('x', '').ok, false);
  assert.equal(verifyPassword('x', 'scrypt$broken').ok, false);
});
