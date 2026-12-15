// Sends email for SmartWattch.
//
// Ways to send, picked automatically from the environment (first match wins):
//   1. Gmail API over HTTPS - set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET and GMAIL_REFRESH_TOKEN
//      (used on Railway, where outbound SMTP is blocked; mail comes from the Gmail account that authorized it).
//   2. Mailjet HTTPS API - set MAILJET_API_KEY and MAILJET_SECRET_KEY.
//   3. Brevo HTTPS API   - set BREVO_API_KEY.
//   4. SMTP (Gmail by default) through Nodemailer - set SMTP_USER and SMTP_PASS (local testing).
// If neither is set, or Nodemailer isn't installed, the message is printed in the server console
// instead so the flow can still be tested.
const fs = require('fs');

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const MAILJET_ENDPOINT = 'https://api.mailjet.com/v3.1/send';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND_ENDPOINT = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
let gmailAccessToken = null; // { token, expiresAt }
let transporter = null;

function gmailConfigured() {
  return Boolean(process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET && process.env.GMAIL_REFRESH_TOKEN);
}

function mailjetConfigured() {
  return Boolean(process.env.MAILJET_API_KEY && process.env.MAILJET_SECRET_KEY);
}

function brevoConfigured() {
  return Boolean(process.env.BREVO_API_KEY);
}

function smtpConfigured() {
  return Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);
}

// "SmartWattch <me@gmail.com>" -> { name: 'SmartWattch', email: 'me@gmail.com' }
function parseFrom(value) {
  const raw = String(value || '').trim();
  const match = /^(.*)<([^>]+)>$/.exec(raw);
  if (match) return { name: match[1].trim().replace(/^"|"$/g, '') || 'SmartWattch', email: match[2].trim() };
  return { name: 'SmartWattch', email: raw };
}

// Brevo's API can't embed inline (cid:) images, so point them at the live site instead.
function inlineImagesToUrls(html, attachments) {
  if (!html || !Array.isArray(attachments)) return html;
  const base = String(process.env.APP_URL || '').replace(/\/+$/, '');
  let out = html;
  for (const a of attachments) {
    if (!a || !a.cid) continue;
    const file = a.filename || (a.path ? a.path.split(/[\\/]/).pop() : '');
    const url = base && file ? `${base}/IMG/${file}` : '';
    out = out.split(`cid:${a.cid}`).join(url);
  }
  return out;
}

// Regular (non-inline) attachments are sent as base64 files.
function brevoAttachments(attachments) {
  if (!Array.isArray(attachments)) return undefined;
  const files = attachments
    .filter((a) => a && !a.cid)
    .map((a) => {
      const content = a.content
        ? Buffer.from(a.content).toString('base64')
        : fs.readFileSync(a.path).toString('base64');
      return { name: a.filename || (a.path ? a.path.split(/[\\/]/).pop() : 'attachment'), content };
    });
  return files.length ? files : undefined;
}

async function sendWithBrevo({ to, subject, text, html, attachments }) {
  const sender = parseFrom(process.env.MAIL_FROM);
  if (!sender.email) throw new Error('MAIL_FROM must be set to a sender address verified in Brevo.');

  const body = {
    sender,
    to: [{ email: to }],
    subject,
    textContent: text || undefined,
    htmlContent: inlineImagesToUrls(html, attachments) || undefined,
    attachment: brevoAttachments(attachments)
  };

  const response = await fetch(BREVO_ENDPOINT, {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'content-type': 'application/json',
      accept: 'application/json'
    },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    let detail = '';
    try { detail = (await response.json()).message || ''; } catch (_) {}
    throw new Error(`Brevo email failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
  }
}

// ---------- Gmail API ----------

async function getGmailAccessToken() {
  if (gmailAccessToken && gmailAccessToken.expiresAt > Date.now() + 60 * 1000) return gmailAccessToken.token;
  const response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GMAIL_CLIENT_ID,
      client_secret: process.env.GMAIL_CLIENT_SECRET,
      refresh_token: process.env.GMAIL_REFRESH_TOKEN,
      grant_type: 'refresh_token'
    }).toString()
  });
  let payload = null;
  try { payload = await response.json(); } catch (_) {}
  if (!response.ok || !payload || !payload.access_token) {
    const detail = payload ? [payload.error, payload.error_description].filter(Boolean).join(': ') : '';
    throw new Error(`Gmail sign-in failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
  }
  gmailAccessToken = { token: payload.access_token, expiresAt: Date.now() + Number(payload.expires_in || 3600) * 1000 };
  return gmailAccessToken.token;
}

// RFC 2047 encoding so names/subjects with any characters survive email headers
function encodeHeader(value) {
  const text = String(value || '');
  return /^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

function wrapBase64(buffer) {
  return buffer.toString('base64').replace(/(.{76})/g, '$1\r\n');
}

function attachmentBuffer(a) {
  return a.content ? Buffer.from(a.content) : fs.readFileSync(a.path);
}

function attachmentName(a) {
  return a.filename || (a.path ? a.path.split(/[\\/]/).pop() : 'attachment');
}

function contentTypeFor(name) {
  const ext = String(name).split('.').pop().toLowerCase();
  return { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf' }[ext]
    || 'application/octet-stream';
}

// Builds a full MIME message. Inline (cid:) images are embedded, so the logo shows without loading the site.
function buildMimeMessage({ from, to, subject, text, html, attachments }) {
  const list = Array.isArray(attachments) ? attachments.filter(Boolean) : [];
  const inline = list.filter((a) => a.cid);
  const regular = list.filter((a) => !a.cid);
  const id = () => `sw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  const CRLF = '\r\n';

  const textPart = (body, type) => [
    `Content-Type: ${type}; charset=UTF-8`,
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(body || '', 'utf8'))
  ].join(CRLF);

  // text + html alternatives
  let body;
  if (html) {
    const alt = id();
    body = [
      `Content-Type: multipart/alternative; boundary="${alt}"`,
      '',
      `--${alt}`, textPart(text, 'text/plain'),
      `--${alt}`, textPart(html, 'text/html'),
      `--${alt}--`
    ].join(CRLF);
  } else {
    body = textPart(text, 'text/plain');
  }

  // inline images next to the html
  if (inline.length) {
    const rel = id();
    const parts = [`Content-Type: multipart/related; boundary="${rel}"`, '', `--${rel}`, body];
    for (const a of inline) {
      const name = attachmentName(a);
      parts.push(`--${rel}`, [
        `Content-Type: ${contentTypeFor(name)}; name="${name}"`,
        'Content-Transfer-Encoding: base64',
        `Content-ID: <${a.cid}>`,
        `Content-Disposition: inline; filename="${name}"`,
        '',
        wrapBase64(attachmentBuffer(a))
      ].join(CRLF));
    }
    parts.push(`--${rel}--`);
    body = parts.join(CRLF);
  }

  // regular file attachments
  if (regular.length) {
    const mixed = id();
    const parts = [`Content-Type: multipart/mixed; boundary="${mixed}"`, '', `--${mixed}`, body];
    for (const a of regular) {
      const name = attachmentName(a);
      parts.push(`--${mixed}`, [
        `Content-Type: ${contentTypeFor(name)}; name="${name}"`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${name}"`,
        '',
        wrapBase64(attachmentBuffer(a))
      ].join(CRLF));
    }
    parts.push(`--${mixed}--`);
    body = parts.join(CRLF);
  }

  const headers = [
    `From: ${from.name ? `${encodeHeader(from.name)} <${from.email}>` : from.email}`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    'MIME-Version: 1.0'
  ];
  return headers.join(CRLF) + CRLF + body;
}

async function sendWithGmail({ to, subject, text, html, attachments }) {
  const sender = parseFrom(process.env.MAIL_FROM);
  const raw = buildMimeMessage({ from: sender, to, subject, text, html, attachments });
  const token = await getGmailAccessToken();
  const response = await fetch(GMAIL_SEND_ENDPOINT, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ raw: Buffer.from(raw, 'utf8').toString('base64url') })
  });
  if (!response.ok) {
    let detail = '';
    try { const p = await response.json(); detail = (p.error && p.error.message) || ''; } catch (_) {}
    if (response.status === 401) gmailAccessToken = null;
    throw new Error(`Gmail email failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
  }
}

// ---------- Mailjet ----------

async function sendWithMailjet({ to, subject, text, html, attachments }) {
  const sender = parseFrom(process.env.MAIL_FROM);
  if (!sender.email) throw new Error('MAIL_FROM must be set to a sender address verified in Mailjet.');

  const files = brevoAttachments(attachments);
  const message = {
    From: { Email: sender.email, Name: sender.name },
    To: [{ Email: to }],
    Subject: subject,
    TextPart: text || undefined,
    HTMLPart: inlineImagesToUrls(html, attachments) || undefined,
    Attachments: files
      ? files.map((f) => ({ ContentType: 'application/octet-stream', Filename: f.name, Base64Content: f.content }))
      : undefined
  };

  const auth = Buffer.from(`${process.env.MAILJET_API_KEY}:${process.env.MAILJET_SECRET_KEY}`).toString('base64');
  const response = await fetch(MAILJET_ENDPOINT, {
    method: 'POST',
    headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ Messages: [message] })
  });

  let payload = null;
  try { payload = await response.json(); } catch (_) {}
  const result = payload && Array.isArray(payload.Messages) ? payload.Messages[0] : null;
  if (!response.ok || (result && result.Status !== 'success')) {
    const errors = result && Array.isArray(result.Errors) ? result.Errors.map((e) => e.ErrorMessage).filter(Boolean) : [];
    const detail = errors.join('; ') || (payload && (payload.ErrorMessage || payload.Message)) || '';
    throw new Error(`Mailjet email failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
  }
}

function getTransporter() {
  if (transporter) return transporter;
  let nodemailer;
  try {
    nodemailer = require('nodemailer');
  } catch (_) {
    return null;
  }
  const port = Number(process.env.SMTP_PORT || 465);
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
  return transporter;
}

async function sendMail({ to, subject, text, html, attachments }) {
  if (gmailConfigured()) {
    await sendWithGmail({ to, subject, text, html, attachments });
    return { delivered: true };
  }
  if (mailjetConfigured()) {
    await sendWithMailjet({ to, subject, text, html, attachments });
    return { delivered: true };
  }
  if (brevoConfigured()) {
    await sendWithBrevo({ to, subject, text, html, attachments });
    return { delivered: true };
  }

  const t = smtpConfigured() ? getTransporter() : null;
  if (!t) {
    const why = smtpConfigured() ? 'nodemailer is not installed (run: npm install)' : 'no GMAIL_*, MAILJET_*, BREVO_API_KEY or SMTP_USER/SMTP_PASS set';
    console.log(`\n📧 [email not sent: ${why}]\nTo: ${to}\nSubject: ${subject}\n${text}\n`);
    return { delivered: false };
  }
  await t.sendMail({
    from: process.env.MAIL_FROM || `SmartWattch <${process.env.SMTP_USER}>`,
    to,
    subject,
    text,
    html,
    attachments
  });
  return { delivered: true };
}

module.exports = { sendMail, smtpConfigured, brevoConfigured, mailjetConfigured, gmailConfigured, parseFrom, inlineImagesToUrls, buildMimeMessage };
