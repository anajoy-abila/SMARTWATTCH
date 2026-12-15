const crypto = require('crypto');

// Passwords are stored as "scrypt$<salt>$<hash>": a random 16-byte salt per user and a
// 64-byte scrypt key. scrypt is deliberately slow, and the salt makes the same password
// produce a different hash for every account.
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
const PREFIX = 'scrypt$';

// Older accounts were stored as an unsalted SHA-512 of (password + secret). They are still
// accepted once, then re-hashed with scrypt on that successful sign-in.
const DEFAULT_LEGACY_SECRET = 'smartwattch_secret_key_2026';

function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const hash = crypto.scryptSync(String(password), salt, KEY_LENGTH);
  return `${PREFIX}${salt.toString('hex')}$${hash.toString('hex')}`;
}

function legacyHash(password, secret) {
  return crypto.createHash('sha512').update(password + secret).digest('hex');
}

function sameBytes(a, b) {
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

// Returns { ok, needsUpgrade }. needsUpgrade is true when the stored hash is the old format.
function verifyPassword(password, stored, legacySecret = process.env.SESSION_SECRET || DEFAULT_LEGACY_SECRET) {
  if (typeof password !== 'string' || !password || typeof stored !== 'string' || !stored) {
    return { ok: false, needsUpgrade: false };
  }

  if (stored.startsWith(PREFIX)) {
    const [saltHex, hashHex] = stored.slice(PREFIX.length).split('$');
    if (!saltHex || !hashHex) return { ok: false, needsUpgrade: false };
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length || KEY_LENGTH);
    return { ok: sameBytes(actual, expected), needsUpgrade: false };
  }

  // Old format: try the configured secret and the original default (used by the seeded admin).
  const storedBytes = Buffer.from(stored, 'utf8');
  const secrets = [...new Set([legacySecret, DEFAULT_LEGACY_SECRET])];
  const ok = secrets.some((secret) => sameBytes(Buffer.from(legacyHash(password, secret), 'utf8'), storedBytes));
  return { ok, needsUpgrade: ok };
}

module.exports = { hashPassword, verifyPassword, legacyHash };
