const crypto = require('crypto');
const path = require('path');

// Forgot-password codes: a 6-digit number emailed to the user. Only an HMAC of the code is
// stored, so a leaked database row can't be typed back in as a valid code.
const CODE_TTL_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_SECONDS = 60;

function generateResetCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function hashResetCode(code, secret = process.env.SESSION_SECRET || 'smartwattch_reset') {
  return crypto.createHmac('sha256', secret).update(String(code)).digest('hex');
}

function isValidResetCodeFormat(code) {
  return typeof code === 'string' && /^\d{6}$/.test(code.trim());
}

// row: { code_hash, expires_at, attempts, used_at }. Returns 'ok' | 'expired' | 'locked' | 'used' | 'wrong'.
function checkResetCode(row, code, now = new Date(), secret) {
  if (!row) return 'expired';
  if (row.used_at) return 'used';
  if (new Date(row.expires_at) <= now) return 'expired';
  if (Number(row.attempts) >= MAX_ATTEMPTS) return 'locked';
  const expected = Buffer.from(String(row.code_hash), 'hex');
  const actual = Buffer.from(hashResetCode(String(code).trim(), secret), 'hex');
  const same = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  return same ? 'ok' : 'wrong';
}

function resetEmail({ name, code }) {
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const text = `${greeting}

Your SmartWattch password reset code is: ${code}

It expires in ${CODE_TTL_MINUTES} minutes. If you didn't ask to reset your password, you can ignore this email; your password stays the same.

— SmartWattch`;
  const safeName = String(name || '').replace(/[<>&"]/g, '');
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;color:#1e293b">
  <div style="text-align:center;margin-bottom:16px">
    <img src="cid:smartwattch-logo" alt="SmartWattch" width="72" height="56" style="display:inline-block;width:72px;height:56px;border:0">
  </div>
  <h2 style="color:#295c34;margin:0 0 12px;text-align:center">SmartWattch password reset</h2>
  <p>${safeName ? `Hi ${safeName},` : 'Hi,'}</p>
  <p>Use this code to reset your password:</p>
  <p style="font-size:32px;font-weight:bold;letter-spacing:8px;background:#edf3ec;color:#142018;padding:16px;text-align:center;border-radius:12px">${code}</p>
  <p style="font-size:13px;color:#64748b">It expires in ${CODE_TTL_MINUTES} minutes. If you didn't ask to reset your password, you can ignore this email; your password stays the same.</p>
</div>`;
  // The logo is attached inside the email (cid), so it shows even when the site isn't online
  const attachments = [{
    filename: 'logo.png',
    path: path.join(__dirname, '..', 'public', 'IMG', 'logo.png'),
    cid: 'smartwattch-logo'
  }];
  return { subject: 'Your SmartWattch password reset code', text, html, attachments };
}

// Welcome email for an account an admin created: the user sets their own password with this code.
const SETUP_CODE_TTL_HOURS = 24;

function setupEmail({ name, username, code, setupUrl }) {
  const safe = (v) => String(v || '').replace(/[<>&"]/g, '');
  const text = `Hi ${name || username},

A SmartWattch account was created for you.
Username: ${username}

To choose your password, open ${setupUrl} and enter this code: ${code}

The code expires in ${SETUP_CODE_TTL_HOURS} hours. If it expires, use "Forgot password?" on the sign-in page to get a new one.

— SmartWattch`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;color:#1e293b">
  <div style="text-align:center;margin-bottom:16px">
    <img src="cid:smartwattch-logo" alt="SmartWattch" width="72" height="56" style="display:inline-block;width:72px;height:56px;border:0">
  </div>
  <h2 style="color:#295c34;margin:0 0 12px;text-align:center">Welcome to SmartWattch</h2>
  <p>Hi ${safe(name || username)},</p>
  <p>A SmartWattch account was created for you. Your username is <b>${safe(username)}</b>.</p>
  <p>Use this code to choose your password:</p>
  <p style="font-size:32px;font-weight:bold;letter-spacing:8px;background:#edf3ec;color:#142018;padding:16px;text-align:center;border-radius:12px">${code}</p>
  <p style="text-align:center"><a href="${safe(setupUrl)}" style="display:inline-block;background:#295c34;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:10px">Set my password</a></p>
  <p style="font-size:13px;color:#64748b">The code expires in ${SETUP_CODE_TTL_HOURS} hours. If it expires, use "Forgot password?" on the sign-in page to get a new one.</p>
</div>`;
  return {
    subject: 'Your SmartWattch account is ready: set your password',
    text,
    html,
    attachments: [{ filename: 'logo.png', path: path.join(__dirname, '..', 'public', 'IMG', 'logo.png'), cid: 'smartwattch-logo' }]
  };
}

module.exports = {
  SETUP_CODE_TTL_HOURS,
  setupEmail,
  CODE_TTL_MINUTES,
  MAX_ATTEMPTS,
  RESEND_COOLDOWN_SECONDS,
  generateResetCode,
  hashResetCode,
  isValidResetCodeFormat,
  checkResetCode,
  resetEmail
};
