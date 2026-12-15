/*
 * SmartWattch demo seed
 * ---------------------
 * Creates ONE demo household account with about six months of realistic usage logs,
 * so the dashboard can be shown with plenty of data.
 *
 *   node scripts/seed-demo.js              (180 days of history, up to yesterday)
 *   node scripts/seed-demo.js --days=365   (a full year)
 *
 * Safe to run again: it replaces only the demo account (matched by its e-mail),
 * and always rebuilds the history so it ends yesterday. The same data is generated
 * every time (fixed random seed), apart from the dates moving forward.
 */
const { hashPassword } = require('../services/passwords');

const DEMO = {
  username: 'demo',
  email: 'demo@smartwattch.local',
  displayName: 'Demo Household',
  password: 'Demo@2026',
  dailyLimitKwh: 14,
  monthlyGoalKwh: 280
};

// name, category (must match the app's categories), rated watts
const APPLIANCES = [
  { key: 'ac',       name: 'Air Conditioner 1.0 HP (Inverter)', category: 'Cooling',       watts: 900 },
  { key: 'fan',      name: 'Stand Fan',                          category: 'Cooling',       watts: 55 },
  { key: 'fridge',   name: 'Refrigerator (2-door)',              category: 'Kitchen',       watts: 80 },
  { key: 'rice',     name: 'Rice Cooker',                        category: 'Kitchen',       watts: 700 },
  { key: 'kettle',   name: 'Electric Kettle',                    category: 'Kitchen',       watts: 1200 },
  { key: 'micro',    name: 'Microwave Oven',                     category: 'Kitchen',       watts: 1000 },
  { key: 'tv',       name: 'LED TV 43"',                         category: 'Entertainment', watts: 70 },
  { key: 'lights',   name: 'LED Lights (whole house)',           category: 'Lighting',      watts: 60 },
  { key: 'washer',   name: 'Washing Machine (7 kg)',             category: 'Laundry',       watts: 400 },
  { key: 'iron',     name: 'Electric Iron',                      category: 'Laundry',       watts: 1000 },
  { key: 'laptop',   name: 'Laptop',                             category: 'General',       watts: 65 },
  { key: 'router',   name: 'Wi-Fi Router',                       category: 'General',       watts: 12 },
  { key: 'desktop',  name: 'Old Desktop PC',                     category: 'General',       watts: 250, archived: true }
];

// Air-conditioner / fan use follows the Philippine seasons (hot Mar-May, cooler Dec-Feb)
const SEASON = [0.6, 0.7, 1.0, 1.15, 1.2, 1.0, 0.95, 0.95, 0.9, 0.9, 0.75, 0.65];

// ---------- small helpers ----------
function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const dayOfWeek = (dateStr) => new Date(`${dateStr}T00:00:00Z`).getUTCDay(); // 0 = Sunday
const roundTo = (v, step) => Math.round(v / step) * step;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, dp) => Math.round(v * 10 ** dp) / 10 ** dp;

// ---------- data generation (pure: no database needed) ----------
function generateDemoData({ today = manilaToday(), days = 180, seed = 2026 } = {}) {
  const rnd = mulberry32(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  const between = (lo, hi) => lo + (hi - lo) * rnd();

  const start = addDays(today, -days);
  const end = addDays(today, -1); // today's hours are capped by the app, so history ends yesterday
  const desktopCutoff = addDays(today, -70); // the old PC was archived about 10 weeks ago
  const awayDates = new Set([-Math.round(days * 0.55), -Math.round(days * 0.55) + 1, -Math.round(days * 0.55) + 2].map((o) => addDays(today, o)));
  const guestDates = new Set([-9, -34, -61, -88].map((o) => addDays(today, o)));
  const correctionDates = new Set([-3, -11, -19, -27].map((o) => addDays(today, o)));
  const voidDates = [{ key: 'tv', date: addDays(today, -6) }, { key: 'kettle', date: addDays(today, -15) }];

  const rows = [];        // normal records
  const corrections = []; // wrong record (voided) + corrected record
  const voidedOnly = [];  // records voided with no replacement

  for (let date = start; date <= end; date = addDays(date, 1)) {
    const dow = dayOfWeek(date);
    const weekend = dow === 0 || dow === 6;
    const month = Number(date.slice(5, 7)) - 1;
    const season = SEASON[month];
    const away = awayDates.has(date);
    const guests = guestDates.has(date);
    const forgot = !away && !guests && !correctionDates.has(date) && rnd() < 0.04; // forgot to log this day
    if (forgot) continue;

    const plan = {};
    plan.fridge = 24;
    plan.router = 24;
    if (!away) {
      plan.ac = clamp(roundTo((weekend ? 6.5 : 5) * season + gauss() * 0.8 + (guests ? 3.5 : 0), 0.25), 1.5, 11);
      plan.fan = clamp(roundTo(6.5 * (0.5 + 0.5 * season) + gauss() * 1.2, 0.5), 2, 12);
      plan.tv = clamp(roundTo((weekend ? 5.5 : 3.5) + gauss() * 0.9 + (guests ? 2 : 0), 0.25), 1, 9);
      plan.lights = clamp(roundTo(5.5 + gauss() * 0.7, 0.25), 3.5, 8);
      if (rnd() < 0.92) plan.rice = clamp(roundTo(1.25 + gauss() * 0.25 + (guests ? 0.75 : 0), 0.25), 0.75, 3);
      if (rnd() < 0.88) plan.kettle = clamp(roundTo(0.35 + gauss() * 0.1 + (guests ? 0.3 : 0), 0.05), 0.15, 1);
      if (rnd() < 0.45) plan.micro = clamp(roundTo(0.2 + gauss() * 0.07, 0.05), 0.1, 0.5);
      if (weekend ? rnd() < 0.5 : rnd() < 0.85) plan.laptop = clamp(roundTo((weekend ? 3 : 7.5) + gauss() * 1.2, 0.25), 1, 12);
      if (dow === 3 || dow === 6 || (dow === 0 && rnd() < 0.4)) plan.washer = clamp(roundTo(1.25 + gauss() * 0.25, 0.25), 0.75, 2);
      if ((dow === 0 || dow === 1) && rnd() < 0.7) plan.iron = clamp(roundTo(0.6 + gauss() * 0.2, 0.25), 0.25, 1.5);
      if (date <= desktopCutoff && !weekend && rnd() < 0.55) plan.desktop = clamp(roundTo(4 + gauss() * 1, 0.25), 1.5, 8);
    }

    for (const [key, hours] of Object.entries(plan)) {
      if (key === 'ac' && correctionDates.has(date)) {
        // entered the wrong hours first, then corrected them: shows the audit trail
        const wrong = [15, 12.5, 18, 10][corrections.length % 4];
        corrections.push({ key, date, wrongHours: wrong, rightHours: hours, reason: `Entered ${wrong} hours by mistake` });
        continue;
      }
      if (voidDates.some((v) => v.key === key && v.date === date)) {
        voidedOnly.push({ key, date, hours, reason: 'Logged on the wrong day' });
        continue;
      }
      rows.push({ key, date, hours: round(hours, 2) });
    }
  }
  return { appliances: APPLIANCES, rows, corrections, voidedOnly, range: { start, end }, today };
}

// ---------- database part ----------
function parseArgs(argv) {
  const out = {};
  for (const a of argv.slice(2)) {
    const m = /^--([a-z]+)=(.+)$/.exec(a);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv);
  const days = Math.min(Math.max(parseInt(args.days || '180', 10) || 180, 30), 730);
  const db = require('../config/db');
  let conn;
  try {
    conn = await db.getConnection();
  } catch (err) {
    console.error(`\nCould not connect to MySQL (${err.code || err.message}).`);
    console.error('1. Make sure MySQL is running (for Docker: "docker compose ps" should show smartwattch-mysql as running).');
    console.error('2. Check .env: DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME. Docker setup: DB_PORT=3307 and DB_PASSWORD=SmartWattch123!');
    console.error('3. If the line "injected env (0)" appeared above, your .env file was not read: it is empty, misnamed (.env.txt) or saved as UTF-16.');
    process.exitCode = 1;
    try { await db.end(); } catch (_) { /* ignore */ }
    return;
  }

  try {
    for (const table of ['users', 'appliances', 'usage_logs', 'rates']) {
      const [t] = await conn.query('SHOW TABLES LIKE ?', [table]);
      if (t.length === 0) {
        throw new Error(`Table "${table}" was not found. Start the server once ("node server.js") so it creates the tables, then run this seed again.`);
      }
    }

    const data = generateDemoData({ days, seed: Number(args.seed) || 2026 });

    await conn.beginTransaction();

    // 1. A rate to price the usage with (the same one the app uses: newest active rate)
    let [[rate]] = await conn.query('SELECT * FROM rates WHERE is_active = 1 ORDER BY effective_start DESC LIMIT 1');
    if (!rate) {
      const monthStart = `${data.today.slice(0, 7)}-01`;
      const [ins] = await conn.query(
        `INSERT INTO rates (rate_per_kwh, rate_basis, source, effective_start, is_active, is_provisional)
         VALUES (15.55, 'Demo reference rate', 'Demo seed', ?, 1, 1)`, [monthStart]);
      [[rate]] = await conn.query('SELECT * FROM rates WHERE id = ?', [ins.insertId]);
      console.log('No MERALCO rate was stored yet, so a demo rate of 15.55 per kWh was added.');
    }
    const rateVal = parseFloat(rate.rate_per_kwh);

    // 2. Remove an older copy of the demo account (never touches any other account)
    const [sameName] = await conn.query('SELECT id, email FROM users WHERE username = ?', [DEMO.username]);
    if (sameName.some((u) => u.email !== DEMO.email)) {
      throw new Error(`A different account already uses the username "${DEMO.username}". Rename or remove it first.`);
    }
    const [old] = await conn.query('SELECT id FROM users WHERE email = ?', [DEMO.email]);
    for (const { id } of old) {
      await conn.query('UPDATE usage_logs SET corrected_from_id = NULL WHERE user_id = ?', [id]);
      await conn.query('DELETE FROM usage_logs WHERE user_id = ?', [id]);
      await conn.query('DELETE FROM appliances WHERE user_id = ?', [id]);
      await conn.query('DELETE FROM user_achievements WHERE user_id = ?', [id]);
      await conn.query('DELETE FROM audit_logs WHERE actor_id = ?', [id]).catch(() => {});
      await conn.query('DELETE FROM users WHERE id = ?', [id]); // password_resets are removed by cascade
    }

    // 3. The account
    const [u] = await conn.query(
      `INSERT INTO users (username, password_hash, role, status, display_name, email,
                          daily_limit_kwh, monthly_goal_kwh, login_streak, last_login_date, created_at)
       VALUES (?, ?, 'end_user', 'active', ?, ?, ?, ?, 24, ?, ?)`,
      [DEMO.username, hashPassword(DEMO.password), DEMO.displayName, DEMO.email,
       DEMO.dailyLimitKwh, DEMO.monthlyGoalKwh, data.today, `${data.range.start} 08:00:00`]
    );
    const userId = u.insertId;

    // 4. Appliances
    const applianceIds = {};
    for (const a of data.appliances) {
      const [r] = await conn.query(
        'INSERT INTO appliances (user_id, name, category, wattage, is_archived, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [userId, a.name, a.category, a.watts, a.archived ? 1 : 0, `${data.range.start} 08:05:00`]
      );
      applianceIds[a.key] = r.insertId;
    }
    const watts = Object.fromEntries(data.appliances.map((a) => [a.key, a.watts]));

    // 5. Usage logs (the same table and values the app writes when a user logs usage)
    const [cols] = await conn.query("SHOW COLUMNS FROM usage_logs LIKE 'rate_applied'");
    const hasRateApplied = cols.length > 0;
    const makeRow = (key, date, hours, extra = {}) => {
      const kwh = (watts[key] * hours) / 1000;
      const cost = kwh * rateVal;
      return {
        user_id: userId, appliance_id: applianceIds[key], usage_date: date, wattage_at_time: watts[key],
        hours_used: hours, estimated_kwh: round(kwh, 4), rate_id: rate.id, rate_per_kwh: rateVal,
        ...(hasRateApplied ? { rate_applied: rateVal } : {}),
        estimated_cost: round(cost, 2), created_at: `${date} 20:${String(10 + (Math.round(hours * 7) % 45)).padStart(2, '0')}:00`,
        ...extra
      };
    };
    const insertRows = async (list) => {
      if (list.length === 0) return;
      const columns = Object.keys(list[0]);
      for (let i = 0; i < list.length; i += 500) {
        const batch = list.slice(i, i + 500).map((row) => columns.map((c) => row[c]));
        await conn.query(`INSERT INTO usage_logs (${columns.join(', ')}) VALUES ?`, [batch]);
      }
    };
    const insertOne = async (row) => {
      const columns = Object.keys(row);
      const [r] = await conn.query(`INSERT INTO usage_logs (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, columns.map((c) => row[c]));
      return r.insertId;
    };

    await insertRows(data.rows.map((r) => makeRow(r.key, r.date, r.hours)));

    for (const c of data.corrections) {
      const wrongId = await insertOne(makeRow(c.key, c.date, c.wrongHours, { is_voided: 1, void_reason: `Corrected: ${c.reason}` }));
      await insertOne(makeRow(c.key, c.date, c.rightHours, { corrected_from_id: wrongId, correction_reason: c.reason }));
    }
    for (const v of data.voidedOnly) {
      await insertOne(makeRow(v.key, v.date, v.hours, { is_voided: 1, void_reason: v.reason }));
    }

    await conn.commit();

    // 6. Summary
    const [months] = await conn.query(
      `SELECT DATE_FORMAT(usage_date, '%Y-%m') AS month, COUNT(DISTINCT usage_date) AS days_logged,
              ROUND(SUM(estimated_kwh), 1) AS kwh, ROUND(SUM(estimated_cost), 2) AS cost
       FROM usage_logs WHERE user_id = ? AND is_voided = 0 GROUP BY month ORDER BY month`, [userId]);
    const [[counts]] = await conn.query(
      `SELECT COUNT(*) AS total, SUM(is_voided = 1) AS voided FROM usage_logs WHERE user_id = ?`, [userId]);

    console.log('\nDemo account ready');
    console.log('------------------');
    console.log(`Username : ${DEMO.username}   (or e-mail ${DEMO.email})`);
    console.log(`Password : ${DEMO.password}`);
    console.log(`Goal / limit : ${DEMO.monthlyGoalKwh} kWh per month, ${DEMO.dailyLimitKwh} kWh per day`);
    console.log(`Appliances : ${data.appliances.length} (1 archived)   Usage records : ${counts.total} (${counts.voided} voided)`);
    console.log(`History : ${data.range.start} to ${data.range.end}   Rate used : ${rateVal} per kWh\n`);
    console.table(months.map((m) => ({ month: m.month, days_logged: m.days_logged, kWh: Number(m.kwh), cost_php: Number(m.cost) })));
    console.log('\nNext: start the server (node server.js), sign in, and open the Achievements tab once so badges are awarded.');
  } catch (err) {
    try { await conn.rollback(); } catch (_) { /* nothing to roll back */ }
    console.error(`\nSeed failed: ${err.message}`);
    process.exitCode = 1;
  } finally {
    conn.release();
    await db.end();
  }
}

if (require.main === module) main();

module.exports = { generateDemoData, main, DEMO, APPLIANCES };