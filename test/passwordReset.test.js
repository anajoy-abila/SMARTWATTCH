const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../services/passwordReset');

test('codes are 6 digits', () => {
  for (let i = 0; i < 200; i++) assert.match(r.generateResetCode(), /^\d{6}$/);
  assert.equal(r.isValidResetCodeFormat('012345'), true);
  assert.equal(r.isValidResetCodeFormat('12345'), false);
  assert.equal(r.isValidResetCodeFormat('abcdef'), false);
});

test('checkResetCode accepts the right code and rejects the rest', () => {
  const now = new Date('2026-12-04T10:00:00Z');
  const row = { code_hash: r.hashResetCode('123456', 's'), expires_at: new Date('2026-12-04T10:05:00Z'), attempts: 0, used_at: null };
  assert.equal(r.checkResetCode(row, '123456', now, 's'), 'ok');
  assert.equal(r.checkResetCode(row, '654321', now, 's'), 'wrong');
  assert.equal(r.checkResetCode({ ...row, expires_at: new Date('2026-12-04T09:59:00Z') }, '123456', now, 's'), 'expired');
  assert.equal(r.checkResetCode({ ...row, attempts: r.MAX_ATTEMPTS }, '123456', now, 's'), 'locked');
  assert.equal(r.checkResetCode({ ...row, used_at: now }, '123456', now, 's'), 'used');
  assert.equal(r.checkResetCode(null, '123456', now, 's'), 'expired');
});

test('the stored hash is not the code itself', () => {
  assert.notEqual(r.hashResetCode('123456', 's'), '123456');
  assert.equal(r.hashResetCode('123456', 's'), r.hashResetCode('123456', 's'));
});
