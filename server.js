const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
require('dotenv').config();

const db = require('./config/db');
const { fetchTypicalRate } = require('./services/meralco');
const { energyTipKey, generateEnergyTips } = require('./services/energyTips');
const { computeForecast } = require('./services/forecast');
const { isDailyLimitWithinMonthlyGoal, isValidApplianceWattage, maxUsageHoursForDate, hoursLimitMessage } = require('./services/userValidation');
const { hashPassword, verifyPassword } = require('./services/passwords');
const {
  CODE_TTL_MINUTES,
  MAX_ATTEMPTS: RESET_MAX_ATTEMPTS,
  RESEND_COOLDOWN_SECONDS,
  generateResetCode,
  hashResetCode,
  isValidResetCodeFormat,
  checkResetCode,
  resetEmail,
  SETUP_CODE_TTL_HOURS,
  setupEmail
} = require('./services/passwordReset');
const { sendMail } = require('./services/mailer');

const app = express();
const PORT = process.env.PORT || 5500;
const CARBON_FACTOR = parseFloat(process.env.CARBON_EMISSION_FACTOR || '0.7122');

app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Checks a signed-in user's current password; an old-format hash is upgraded to scrypt on success.
async function checkCurrentPassword(userId, password) {
  const [rows] = await db.query('SELECT password_hash FROM users WHERE id = ?', [userId]);
  if (!rows.length) return false;
  const result = verifyPassword(password, rows[0].password_hash);
  if (result.ok && result.needsUpgrade) {
    await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(password), userId]);
  }
  return result.ok;
}

function getManilaDateStr(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(d);
}
// Columns the admin Achievements page needs (version history, period, effective date).
// Called at startup and before every achievement read/write; the full check runs once per server start,
// then is skipped (it re-runs on the next start, or if a check fails part-way).
let achievementSchemaReady = false;
const DEFAULT_BADGE_IMAGES = {
  FIRST_RECORD: 'IMG/badges/badge-1795750079765.png',
  CONSISTENT_TRACKER: 'IMG/badges/badge-1795750085075.png',
  ENERGY_SAVER: 'IMG/badges/badge-1795750091083.png',
  GOAL_ACHIEVER: 'IMG/badges/badge-1795750097894.png'
};
async function ensureAchievementColumns() {
  if (achievementSchemaReady) return;
  const [cols] = await db.query(`
    SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'achievements'
  `);
  const have = new Set(cols.map((column) => column.COLUMN_NAME));
  const needed = {
    version: 'INT NOT NULL DEFAULT 1',
    measurement_period: "VARCHAR(30) NOT NULL DEFAULT 'Not required'",
    effective_from: 'DATE NULL'
  };
  for (const [name, definition] of Object.entries(needed)) {
    if (!have.has(name)) await db.query(`ALTER TABLE achievements ADD COLUMN ${name} ${definition}`);
  }
  // Weekly periods were removed; monthly-goal and reduction badges are judged by calendar month
  await db.query(`UPDATE achievements SET measurement_period = 'Calendar month'
    WHERE measurement_period = 'Calendar week'
       OR (criteria_type IN ('MONTHLY_GOAL', 'ENERGY_REDUCTION') AND measurement_period <> 'Calendar month')`);

  // Badge images are stored as paths (IMG/badges/badge-123.png), which do not fit the old VARCHAR(10)
  const [[iconCol]] = await db.query(`
    SELECT CHARACTER_MAXIMUM_LENGTH AS len FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'achievements' AND COLUMN_NAME = 'icon'
  `);
  if (iconCol && Number(iconCol.len) < 255) {
    await db.query(`ALTER TABLE achievements MODIFY COLUMN icon VARCHAR(255) NOT NULL DEFAULT '🏆'`);
  }

  // Version history: one row per version of an achievement's rules
  await db.query(`
    CREATE TABLE IF NOT EXISTS achievement_versions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      achievement_id INT NOT NULL,
      version INT NOT NULL,
      title VARCHAR(100) NOT NULL,
      description VARCHAR(255) NOT NULL,
      icon VARCHAR(255) NOT NULL DEFAULT '🏆',
      criteria_type VARCHAR(50) NOT NULL,
      target_value DECIMAL(8, 2) NOT NULL,
      measurement_period VARCHAR(30) NOT NULL DEFAULT 'Not required',
      effective_from DATE NULL,
      changed_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_achievement_version (achievement_id, version),
      FOREIGN KEY (achievement_id) REFERENCES achievements(id) ON DELETE CASCADE,
      FOREIGN KEY (changed_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `);

  // Remember which version of the rules each earned badge was awarded under
  const [uaCols] = await db.query(`
    SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_achievements' AND COLUMN_NAME = 'achievement_version'
  `);
  if (!uaCols.length) {
    await db.query('ALTER TABLE user_achievements ADD COLUMN achievement_version INT NOT NULL DEFAULT 1');
  }

  // Give achievements that pre-date the history table their current version as a starting snapshot
  await db.query(`
    INSERT INTO achievement_versions
      (achievement_id, version, title, description, icon, criteria_type, target_value, measurement_period, effective_from)
    SELECT a.id, a.version, a.title, a.description, a.icon, a.criteria_type, a.target_value,
           a.measurement_period, COALESCE(a.effective_from, DATE(a.created_at))
    FROM achievements a
    WHERE NOT EXISTS (
      SELECT 1 FROM achievement_versions v WHERE v.achievement_id = a.id AND v.version = a.version
    )
  `);
  // The team's badge artwork for the four built-in achievements (files are in public/IMG/badges).
  // Only replaces an emoji icon, so a picture an admin uploads later is never overwritten.
  for (const [code, image] of Object.entries(DEFAULT_BADGE_IMAGES)) {
    await db.query("UPDATE achievements SET icon = ? WHERE code = ? AND icon NOT LIKE 'IMG/%'", [image, code]);
    await db.query(
      `UPDATE achievement_versions v JOIN achievements a ON a.id = v.achievement_id
       SET v.icon = a.icon
       WHERE a.code = ? AND v.version = a.version AND v.icon NOT LIKE 'IMG/%'`,
      [code]
    );
  }
  achievementSchemaReady = true;
}

// Saves the achievement's current rules as its version row. A criteria change bumps `version`, which adds a new row;
// a cosmetic edit (title, description, badge image) refreshes the row for the version that is already current.
async function snapshotAchievementVersion(achievementId, changedBy) {
  await db.query(
    `INSERT INTO achievement_versions
       (achievement_id, version, title, description, icon, criteria_type, target_value, measurement_period, effective_from, changed_by)
     SELECT a.id, a.version, a.title, a.description, a.icon, a.criteria_type, a.target_value,
            a.measurement_period, COALESCE(a.effective_from, DATE(a.created_at)), ?
     FROM achievements a WHERE a.id = ?
     ON DUPLICATE KEY UPDATE
       title = VALUES(title), description = VALUES(description), icon = VALUES(icon),
       criteria_type = VALUES(criteria_type), target_value = VALUES(target_value),
       measurement_period = VALUES(measurement_period), effective_from = VALUES(effective_from),
       changed_by = VALUES(changed_by)`,
    [changedBy || null, achievementId]
  );
}
// 1. Database Repair Routine
async function repairDatabaseSchema() {
  try {
    // Users table
    await db.query(`
      CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(64) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        role ENUM('end_user', 'system_admin') NOT NULL DEFAULT 'end_user',
        status ENUM('active', 'inactive') NOT NULL DEFAULT 'active',
        status_reason VARCHAR(255) NULL,
        display_name VARCHAR(100) NULL,
        email VARCHAR(255) NULL UNIQUE,
        daily_limit_kwh DECIMAL(10, 2) NOT NULL DEFAULT 10.00,
        monthly_goal_kwh DECIMAL(10, 2) NOT NULL DEFAULT 200.00,
        login_streak INT NOT NULL DEFAULT 1,
        last_login_date DATE NULL,
        session_token VARCHAR(255) NULL,
        profile_pic MEDIUMTEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const [userColumns] = await db.query(`
      SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'
    `);
    const userColumnNames = new Set(userColumns.map((column) => column.COLUMN_NAME));
    const requiredUserColumns = {
      status_reason: 'VARCHAR(255) NULL',
      display_name: 'VARCHAR(100) NULL',
      email: 'VARCHAR(255) NULL UNIQUE',
      daily_limit_kwh: 'DECIMAL(10, 2) NOT NULL DEFAULT 10.00',
      monthly_goal_kwh: 'DECIMAL(10, 2) NOT NULL DEFAULT 200.00',
      login_streak: 'INT NOT NULL DEFAULT 1',
      last_login_date: 'DATE NULL',
      session_token: 'VARCHAR(255) NULL',
      profile_pic: 'MEDIUMTEXT NULL'
    };
    for (const [name, definition] of Object.entries(requiredUserColumns)) {
      if (!userColumnNames.has(name)) {
        await db.query(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
      }
    }

    // Appliances table
    await db.query(`
      CREATE TABLE IF NOT EXISTS appliances (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        name VARCHAR(100) NOT NULL,
        category VARCHAR(50) NOT NULL DEFAULT 'General',
        wattage DECIMAL(10, 2) NOT NULL DEFAULT 100.00,
        is_archived TINYINT(1) NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Rates table
    await db.query(`
      CREATE TABLE IF NOT EXISTS rates (
        id INT AUTO_INCREMENT PRIMARY KEY,
        rate_per_kwh DECIMAL(10, 4) NOT NULL DEFAULT 11.95,
        rate_basis VARCHAR(100) NOT NULL DEFAULT 'Overall Residential Reference Rate',
        source VARCHAR(100) NOT NULL DEFAULT 'Meralco',
        effective_start DATE NOT NULL,
        effective_end DATE NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        is_provisional TINYINT(1) NOT NULL DEFAULT 0,
        retrieved_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const [rateColumns] = await db.query(`
      SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'rates'
    `);
    if (!rateColumns.some((column) => column.COLUMN_NAME === 'effective_end')) {
      await db.query('ALTER TABLE rates ADD COLUMN effective_end DATE NULL');
    }
    if (!rateColumns.some((column) => column.COLUMN_NAME === 'is_provisional')) {
      await db.query('ALTER TABLE rates ADD COLUMN is_provisional TINYINT(1) NOT NULL DEFAULT 0');
    }

    await db.query(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        actor_id INT NULL,
        actor_role VARCHAR(30) NOT NULL,
        action VARCHAR(100) NOT NULL,
        affected_module VARCHAR(50) NOT NULL,
        affected_record_id INT NULL,
        outcome ENUM('SUCCESS', 'FAILURE') NOT NULL DEFAULT 'SUCCESS',
        reason VARCHAR(255) NULL,
        details_json JSON NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await db.query(`
      CREATE TABLE IF NOT EXISTS meralco_api_attempts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        trigger_type ENUM('startup', 'scheduled', 'admin_retry') NOT NULL,
        triggered_by INT NULL,
        outcome ENUM('SUCCESS', 'FAILURE') NOT NULL,
        rate_month CHAR(7) NULL,
        error_code VARCHAR(64) NULL,
        detail VARCHAR(500) NULL,
        source_url VARCHAR(2048) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_meralco_attempts_created_at (created_at)
      )
    `);

    const [ratesCount] = await db.query('SELECT COUNT(*) as cnt FROM rates');
    if (ratesCount[0].cnt === 0) {
      await db.query(`INSERT INTO rates (rate_per_kwh, rate_basis, source, effective_start, is_active, is_provisional) VALUES (11.95, 'Overall Residential Reference Rate', 'Meralco (fallback)', '2026-01-01', 1, 1)`);
    }

    // Usage logs table
    await db.query(`
      CREATE TABLE IF NOT EXISTS usage_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        appliance_id INT NOT NULL,
        usage_date DATE NOT NULL,
        wattage_at_time DECIMAL(10, 2) NOT NULL DEFAULT 100.00,
        hours_used DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
        estimated_kwh DECIMAL(10, 4) NOT NULL DEFAULT 0.0000,
        rate_id INT NULL,
        rate_per_kwh DECIMAL(10, 4) NOT NULL DEFAULT 11.95,
        estimated_cost DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        is_voided TINYINT(1) NOT NULL DEFAULT 0,
        void_reason VARCHAR(255) NULL,
        corrected_from_id INT NULL,
        correction_reason VARCHAR(255) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Check usage_logs columns and patch legacy fields (rate_applied, wattage, etc.)
    const [usageCols] = await db.query(`
      SELECT COLUMN_NAME, IS_NULLABLE, COLUMN_DEFAULT
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usage_logs'
    `);
    const existingColNames = usageCols.map(c => c.COLUMN_NAME);

    // If rate_applied exists as NOT NULL without default, patch it
    if (existingColNames.includes('rate_applied')) {
      await db.query(`ALTER TABLE usage_logs MODIFY COLUMN rate_applied DECIMAL(10, 4) NULL DEFAULT 11.9500`);
      console.log('✅ Patched legacy column: rate_applied is now nullable with a default value.');
    }

    // Ensure all standard columns exist and have appropriate defaults
    if (!existingColNames.includes('rate_id')) await db.query(`ALTER TABLE usage_logs ADD COLUMN rate_id INT NULL DEFAULT 1`);
    if (!existingColNames.includes('rate_per_kwh')) await db.query(`ALTER TABLE usage_logs ADD COLUMN rate_per_kwh DECIMAL(10, 4) NOT NULL DEFAULT 11.9500`);
    if (!existingColNames.includes('is_voided')) await db.query(`ALTER TABLE usage_logs ADD COLUMN is_voided TINYINT(1) NOT NULL DEFAULT 0`);
    if (!existingColNames.includes('void_reason')) await db.query(`ALTER TABLE usage_logs ADD COLUMN void_reason VARCHAR(255) NULL`);
    if (!existingColNames.includes('corrected_from_id')) await db.query(`ALTER TABLE usage_logs ADD COLUMN corrected_from_id INT NULL`);
    if (!existingColNames.includes('correction_reason')) await db.query(`ALTER TABLE usage_logs ADD COLUMN correction_reason VARCHAR(255) NULL`);

    if (!existingColNames.includes('wattage_at_time')) {
      if (existingColNames.includes('wattage')) {
        await db.query(`ALTER TABLE usage_logs CHANGE COLUMN wattage wattage_at_time DECIMAL(10, 2) NOT NULL DEFAULT 100.00`);
      } else {
        await db.query(`ALTER TABLE usage_logs ADD COLUMN wattage_at_time DECIMAL(10, 2) NOT NULL DEFAULT 100.00`);
      }
    } else {
      await db.query(`ALTER TABLE usage_logs MODIFY COLUMN wattage_at_time DECIMAL(10, 2) NOT NULL DEFAULT 100.00`);
    }

    // Ensure decimal precision in appliances
    await db.query(`ALTER TABLE appliances MODIFY COLUMN wattage DECIMAL(10, 2) NOT NULL DEFAULT 100.00`);

    // Achievements (definitions + badges awarded to users)
    await db.query(`
      CREATE TABLE IF NOT EXISTS achievements (
        id INT AUTO_INCREMENT PRIMARY KEY,
        code VARCHAR(50) NOT NULL UNIQUE,
        title VARCHAR(100) NOT NULL,
        description VARCHAR(255) NOT NULL,
        icon VARCHAR(255) NOT NULL DEFAULT '🏆',
        criteria_type VARCHAR(50) NOT NULL,
        target_value DECIMAL(8, 2) NOT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS user_achievements (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        achievement_id INT NOT NULL,
        achievement_version INT NOT NULL DEFAULT 1,
        awarded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        measurement_period VARCHAR(50) NULL,
        UNIQUE KEY uq_user_badge (user_id, achievement_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (achievement_id) REFERENCES achievements(id) ON DELETE RESTRICT
      )
    `);

        await ensureAchievementColumns();

    // Admin-managed energy-saving tips and alerts
    await db.query(`
      CREATE TABLE IF NOT EXISTS energy_tips (
        id INT AUTO_INCREMENT PRIMARY KEY,
        applies_to VARCHAR(50) NOT NULL,
        label VARCHAR(50) NULL,
        title VARCHAR(120) NOT NULL,
        tip_text VARCHAR(500) NOT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);
    const [[tipCount]] = await db.query('SELECT COUNT(*) AS cnt FROM energy_tips');
    if (Number(tipCount.cnt) === 0) {
      await db.query(
        `INSERT INTO energy_tips (applies_to, label, title, tip_text) VALUES ?`,
        [[
          ['Alert', 'Alert', 'Daily Limit Reached', "Today's recorded usage ({todayKwh} kWh) reached your daily threshold of {dailyLimitKwh} kWh. Unplug idle devices to curb overage."],
          ['Cooling', 'Cooling', 'Optimal Air Conditioner Setting', 'Running your AC at 24°C–25°C instead of 20°C reduces compressor workload, lowering daily electricity consumption by up to 25%.'],
          ['Kitchen', 'Kitchen', 'Refrigerator Airflow & Door Seals', 'Maintain a 3-inch gap behind your refrigerator for coil ventilation. Worn rubber door gaskets cause cold leaks, spiking monthly power draw.'],
          ['Entertainment', 'Standby Power', 'Eliminate Phantom Power Draw', 'Gaming consoles, PCs, and smart TVs on standby consume 5–15W continuously. Use switchable extension strips to eliminate idle power.'],
          ['Laundry', 'Laundry', 'Full Laundry Loads', 'Wash full batches using cold water wash cycles to save up to 80% on water heating energy.'],
          ['General', 'General', 'Track Peak Appliance Usage', 'Heating and cooling appliances drive the majority of household costs. Consistently record daily hours to pinpoint conservation opportunities.']
        ]]
      );
    }

    // Carbon emission factor history (the newest row is the one in use)
    await db.query(`
      CREATE TABLE IF NOT EXISTS emission_factors (
        id INT AUTO_INCREMENT PRIMARY KEY,
        factor DECIMAL(8, 4) NOT NULL,
        source VARCHAR(150) NOT NULL,
        coverage VARCHAR(100) NOT NULL DEFAULT 'Philippines',
        period_start DATE NOT NULL,
        updated_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    const [[factorCount]] = await db.query('SELECT COUNT(*) AS cnt FROM emission_factors');
    if (Number(factorCount.cnt) === 0) {
      await db.query(
        'INSERT INTO emission_factors (factor, source, coverage, period_start) VALUES (?, ?, ?, ?)',
        [CARBON_FACTOR, 'Configured emission factor', 'Philippines', getManilaDateStr()]
      );
    }

    // Forgot-password codes (only an HMAC of each code is stored)
    await db.query(`
      CREATE TABLE IF NOT EXISTS password_resets (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        code_hash CHAR(64) NOT NULL,
        expires_at DATETIME NOT NULL,
        attempts INT NOT NULL DEFAULT 0,
        used_at DATETIME NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_password_resets_user (user_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);

    console.log('✅ Database schema verified. Legacy constraints resolved.');
  } catch (err) {
    console.error('Database migration error:', err);
    throw err;
  }
}

// Authentication Middleware
async function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const [users] = await db.query(
      'SELECT id, username, role, status, display_name, email, login_streak, daily_limit_kwh, monthly_goal_kwh, profile_pic, created_at, last_login_date FROM users WHERE session_token = ?',
      [token]
    );

    if (users.length === 0 || users[0].status === 'inactive') {
      return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    }

    req.user = users[0];
    next();
  } catch (err) {
    return res.status(500).json({ error: 'Session error' });
  }
}

// Strict Validators
function isValidFullName(name) {
  return name.length >= 2 && name.length <= 100 && /^[\p{L}][\p{L} .'-]*$/u.test(name);
}

function isValidEmail(email) {
  return email.length <= 255 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function isValidUsername(username) {
  return /^[a-zA-Z0-9_]{4,20}$/.test(username);
}

function isValidPassword(password) {
  return typeof password === 'string'
    && password.length >= 8
    && /[a-z]/.test(password)
    && /[A-Z]/.test(password)
    && /\d/.test(password)
    && /[^A-Za-z0-9]/.test(password);
}

async function writeAuditLog({ actorId, actorRole, action, module, recordId = null, outcome = 'SUCCESS', reason = null }) {
  const [columns] = await db.query(`
    SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_logs'
  `);
  const names = new Set(columns.map((column) => column.COLUMN_NAME));

  if (names.has('actor_id')) {
    await db.query(
      `INSERT INTO audit_logs (actor_id, actor_role, action, affected_module, affected_record_id, outcome, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [actorId, actorRole, action, module, recordId, outcome, reason]
    );
    return;
  }

  if (names.has('actor_user_id') && names.has('occurred_at')) {
    const migrationModule = module === 'Account' ? 'auth' : module === 'Rate' ? 'rate_management' : 'user_management';
    await db.query(
      `INSERT INTO audit_logs
       (actor_type, actor_user_id, module, action, entity_type, entity_id, outcome, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [actorRole === 'system_admin' ? 'admin' : 'end_user', actorId, migrationModule, action, module, recordId == null ? null : String(recordId), outcome.toLowerCase(), reason]
    );
    return;
  }

  throw new Error('Unsupported audit_logs schema.');
}

// Records an end-user action in the audit log without ever failing the user's request.
function auditUser(user, action, module, recordId = null, reason = null, outcome = 'SUCCESS') {
  return writeAuditLog({
    actorId: user.id,
    actorRole: user.role || 'end_user',
    action,
    module,
    recordId,
    outcome,
    reason: reason ? String(reason).slice(0, 255) : null
  }).catch((err) => console.error('Audit log error:', err.message));
}

function isAdmin(req, res, next) {
  return authenticate(req, res, () => {
    if (req.user.role !== 'system_admin') {
      return res.status(403).json({ error: 'System administrator access required.' });
    }
    next();
  });
}

function adminPage(value, fallback = 0) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function accountId(id) {
  return `U-${String(id).padStart(6, '0')}`;
}

function adminModule(value) {
  const modules = {
    Account: 'Account',
    auth: 'Account',
    user_management: 'Account',
    Achievement: 'Achievement',
    achievement_management: 'Achievement',
    Rate: 'Rate',
    rate_management: 'Rate',
    Recommendation: 'Recommendation',
    recommendations: 'Recommendation'
  };
  return modules[value] || value || 'System';
}

function adminOutcome(value) {
  const normalized = String(value || '').toUpperCase();
  if (normalized === 'SUCCESS') return 'SUCCESS';
  if (normalized === 'DENIED' || normalized === 'FLAGGED') return 'FLAGGED';
  return 'FAILED';
}

function meralcoErrorCode(error) {
  const message = String(error && error.message || '');
  if (/timed out/i.test(message)) return 'TIMEOUT';
  if (/older than the latest stored rate/i.test(message)) return 'STALE_RATE_DATA';
  if (/rate month in the future/i.test(message)) return 'FUTURE_RATE_DATA';
  if (/HTTP \d+/i.test(message)) return 'HTTP_ERROR';
  if (/invalid|valid 200-kWh|rate month/i.test(message)) return 'INVALID_RESPONSE';
  return 'API_UNAVAILABLE';
}

async function recordMeralcoAttempt({ triggerType, triggeredBy, outcome, rateMonth = null, errorCode = null, detail = null, sourceUrl = null }) {
  const [result] = await db.query(
    `INSERT INTO meralco_api_attempts
      (trigger_type, triggered_by, outcome, rate_month, error_code, detail, source_url)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [triggerType, triggeredBy, outcome, rateMonth, errorCode, detail && detail.slice(0, 500), sourceUrl]
  );
  return result.insertId;
}

async function persistMeralcoRate(rate) {
  const rateMonth = rate.effectiveStart.slice(0, 7);
  const currentMonth = getManilaDateStr().slice(0, 7);
  if (rateMonth > currentMonth) {
    throw new Error('Meralco API returned a rate month in the future.');
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [latestRows] = await connection.query(
      `SELECT DATE_FORMAT(effective_start, '%Y-%m-%d') AS effective_start
       FROM rates ORDER BY effective_start DESC, id DESC LIMIT 1 FOR UPDATE`
    );
    const latestMonth = latestRows.length ? latestRows[0].effective_start.slice(0, 7) : null;
    if (latestMonth && rateMonth < latestMonth) {
      throw new Error('Meralco API returned a rate older than the latest stored rate.');
    }

    const [existingRows] = await connection.query(
      'SELECT id FROM rates WHERE effective_start = ? ORDER BY id DESC LIMIT 1 FOR UPDATE',
      [rate.effectiveStart]
    );
    const rateBasis = 'Typical household total rate (200 kWh)';
    const rateSource = 'Meralco via meralco-ph API';
    const isProvisional = rate.warning ? 1 : 0;

    if (existingRows.length) {
      const currentId = existingRows[0].id;
      await connection.query('UPDATE rates SET is_active = 0 WHERE id <> ?', [currentId]);
      await connection.query(
        `UPDATE rates
         SET rate_per_kwh = ?, rate_basis = ?, source = ?, effective_end = NULL,
             is_active = 1, is_provisional = ?, retrieved_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [rate.rate, rateBasis, rateSource, isProvisional, currentId]
      );
    } else {
      await connection.query(
        `UPDATE rates
         SET is_active = 0, effective_end = DATE_SUB(?, INTERVAL 1 DAY)
         WHERE is_active = 1 AND effective_start < ?`,
        [rate.effectiveStart, rate.effectiveStart]
      );
      await connection.query(
        `INSERT INTO rates
          (rate_per_kwh, rate_basis, source, effective_start, effective_end, is_active, is_provisional, retrieved_at)
         VALUES (?, ?, ?, ?, NULL, 1, ?, CURRENT_TIMESTAMP)`,
        [rate.rate, rateBasis, rateSource, rate.effectiveStart, isProvisional]
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

let meralcoRefreshPromise = null;
async function refreshMeralcoRate(triggerType = 'scheduled', triggeredBy = null) {
  if (meralcoRefreshPromise) return meralcoRefreshPromise;
  meralcoRefreshPromise = (async () => {
    let rate;
    try {
      rate = await fetchTypicalRate();
      await persistMeralcoRate(rate);
      const attemptId = await recordMeralcoAttempt({
        triggerType,
        triggeredBy,
        outcome: 'SUCCESS',
        rateMonth: rate.period,
        detail: rate.warning || `Stored ${rate.period} rate: ₱${rate.rate.toFixed(4)}/kWh.`,
        sourceUrl: rate.sourceUrl
      });
      return { success: true, attemptId, rate: rate.rate, period: rate.period, warning: rate.warning };
    } catch (error) {
      const attemptId = await recordMeralcoAttempt({
        triggerType,
        triggeredBy,
        outcome: 'FAILURE',
        rateMonth: rate ? rate.period : null,
        errorCode: meralcoErrorCode(error),
        detail: error.message,
        sourceUrl: rate ? rate.sourceUrl : null
      });
      console.error(`Meralco rate refresh failed (${triggerType}):`, error.message);
      return { success: false, attemptId, error: error.message };
    }
  })().finally(() => {
    meralcoRefreshPromise = null;
  });
  return meralcoRefreshPromise;
}

// --- AUTHENTICATION ---

app.post('/api/auth/register', async (req, res) => {
  const { username, password, fullName, email } = req.body;

  if (typeof fullName !== 'string' || !isValidFullName(fullName.trim())) {
    return res.status(400).json({
      error: 'Full name must be 2–100 characters and contain only letters, spaces, periods, apostrophes, and hyphens.'
    });
  }

  if (typeof email !== 'string' || !isValidEmail(email.trim())) {
    return res.status(400).json({ error: 'Please enter a valid email address (e.g. name@example.com).' });
  }

  if (typeof username !== 'string' || !isValidUsername(username.trim())) {
    return res.status(400).json({
      error: 'Username must be 4–20 characters and contain only letters, numbers, and underscores.'
    });
  }

  if (!password || !isValidPassword(password)) {
    return res.status(400).json({
      error: 'Password must be at least 8 characters long and include an uppercase letter, lowercase letter, number, and special character.'
    });
  }

  try {
    const hashed = hashPassword(password);
    const [created] = await db.query(
      'INSERT INTO users (username, password_hash, display_name, email, role, status, login_streak) VALUES (?, ?, ?, ?, "end_user", "active", 1)',
      [username.trim(), hashed, fullName.trim().replace(/\s+/g, ' '), email.trim().toLowerCase()]
    );
    await auditUser({ id: created.insertId, role: 'end_user' }, 'Create account', 'Account', created.insertId);
    res.status(201).json({ message: 'Account created successfully! You may now sign in.' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      if (String(err.sqlMessage || err.message).includes('email')) {
        return res.status(409).json({ error: 'That email is already registered. Please use another or sign in.' });
      }
      return res.status(409).json({ error: 'That username is already taken. Please choose another.' });
    }
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;
  if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'Username or email and password are required' });
  }

  try {
    const identifier = username.trim();
    const [candidates] = await db.query(
      'SELECT * FROM users WHERE username = ? OR email = ?',
      [identifier, identifier.toLowerCase()]
    );
    const users = [];
    for (const candidate of candidates) {
      const result = verifyPassword(password, candidate.password_hash);
      if (!result.ok) continue;
      // Accounts still on the old SHA-512 hash are moved to salted scrypt on this sign-in
      if (result.needsUpgrade) {
        candidate.password_hash = hashPassword(password);
        await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [candidate.password_hash, candidate.id]);
      }
      users.push(candidate);
      break;
    }

    if (users.length === 0) {
      return res.status(401).json({ error: 'Invalid username/email or password.' });
    }

    const user = users[0];
    if (user.status === 'inactive') {
      return res.status(403).json({ error: 'Account is deactivated. Please contact support.' });
    }

    // Precise Streak Calculation in Asia/Manila (Fixes the multiple-increment bug)
    const todayManila = getManilaDateStr();
    let newStreak = user.login_streak || 1;

    const createdAtManila = getManilaDateStr(new Date(user.created_at));
    if (createdAtManila === todayManila) {
      newStreak = 1; // Created today: streak is 1
    } else if (user.last_login_date) {
      const lastLoginManila = getManilaDateStr(new Date(user.last_login_date));

      if (lastLoginManila === todayManila) {
        // Logged in multiple times on the same calendar day: preserve streak without incrementing
        newStreak = user.login_streak || 1;
      } else {
        const [y1, m1, d1] = lastLoginManila.split('-').map(Number);
        const [y2, m2, d2] = todayManila.split('-').map(Number);
        const diffDays = Math.round((new Date(Date.UTC(y2, m2 - 1, d2)) - new Date(Date.UTC(y1, m1 - 1, d1))) / (1000 * 60 * 60 * 24));

        if (diffDays === 1) {
          newStreak = (user.login_streak || 0) + 1;
        } else if (diffDays > 1) {
          newStreak = 1;
        }
      }
    } else {
      newStreak = 1;
    }

    const token = crypto.randomBytes(32).toString('hex');
    await db.query('UPDATE users SET login_streak = ?, last_login_date = ?, session_token = ? WHERE id = ?', [
      newStreak,
      todayManila,
      token,
      user.id
    ]);

    await auditUser(user, 'Sign in', 'Account', user.role === 'system_admin' ? null : user.id);

    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.display_name || user.username,
        email: user.email || null,
        role: user.role,
        streak: newStreak,
        profilePic: user.profile_pic || null,
        dailyLimitKwh: parseFloat(user.daily_limit_kwh || 10),
        monthlyGoalKwh: parseFloat(user.monthly_goal_kwh || 200)
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Database login error: ' + err.message });
  }
});

// --- FORGOT PASSWORD ---
// Step 1: email a 6-digit code. The reply is the same whether or not the email is registered,
// so this page can't be used to find out which emails have accounts.
const FORGOT_GENERIC_MESSAGE = 'If that email is registered, we sent a 6-digit code to it. Check your inbox (and spam folder).';

async function findResetUser(email) {
  const [rows] = await db.query(
    'SELECT id, role, status, display_name, username, email FROM users WHERE email = ? LIMIT 1',
    [email.trim().toLowerCase()]
  );
  return rows[0] || null;
}

async function latestResetRow(userId) {
  const [rows] = await db.query(
    'SELECT * FROM password_resets WHERE user_id = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1',
    [userId]
  );
  return rows[0] || null;
}

app.post('/api/auth/forgot-password', async (req, res) => {
  const { email } = req.body || {};
  if (typeof email !== 'string' || !isValidEmail(email.trim())) {
    return res.status(400).json({ error: 'Please enter a valid email address (e.g. name@example.com).' });
  }

  try {
    const user = await findResetUser(email);
    if (!user || user.status !== 'active') {
      return res.json({ message: FORGOT_GENERIC_MESSAGE, cooldownSeconds: RESEND_COOLDOWN_SECONDS });
    }

    const [[recent]] = await db.query(
      'SELECT TIMESTAMPDIFF(SECOND, MAX(created_at), NOW()) AS age FROM password_resets WHERE user_id = ?',
      [user.id]
    );
    if (recent && recent.age !== null && Number(recent.age) < RESEND_COOLDOWN_SECONDS) {
      const wait = RESEND_COOLDOWN_SECONDS - Number(recent.age);
      return res.status(429).json({ error: `Please wait ${wait} seconds before requesting another code.`, cooldownSeconds: wait });
    }

    const code = generateResetCode();
    // A new code cancels any older one that hasn't been used
    await db.query('UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL', [user.id]);
    await db.query(
      'INSERT INTO password_resets (user_id, code_hash, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE))',
      [user.id, hashResetCode(code), CODE_TTL_MINUTES]
    );

    const mail = resetEmail({ name: user.display_name || user.username, code });
    try {
      await sendMail({ to: user.email, ...mail });
      await auditUser(user, 'Request password reset code', 'Account', user.role === 'system_admin' ? null : user.id);
    } catch (mailErr) {
      console.error('Password reset email failed:', mailErr.message);
      await auditUser(user, 'Request password reset code', 'Account', user.role === 'system_admin' ? null : user.id, mailErr.message, 'FAILURE');
      return res.status(502).json({ error: 'We could not send the email right now. Please try again in a few minutes.' });
    }

    res.json({ message: FORGOT_GENERIC_MESSAGE, cooldownSeconds: RESEND_COOLDOWN_SECONDS });
  } catch (err) {
    console.error('Forgot password error:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Step 2 (optional check before showing the new-password fields)
async function checkCodeForEmail(email, code) {
  const user = await findResetUser(email);
  if (!user || user.status !== 'active') return { result: 'expired' };
  const row = await latestResetRow(user.id);
  const [[now]] = await db.query('SELECT NOW() AS now');
  const result = checkResetCode(row, code, new Date(now.now));
  if (result === 'wrong') {
    await db.query('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?', [row.id]);
  }
  return { result, user, row };
}

function resetCodeError(result, row) {
  if (result === 'wrong') {
    const left = Math.max(0, RESET_MAX_ATTEMPTS - (Number(row.attempts) + 1));
    return left > 0
      ? `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} left.`
      : 'Too many incorrect attempts. Please request a new code.';
  }
  if (result === 'locked') return 'Too many incorrect attempts. Please request a new code.';
  return 'This code has expired or is no longer valid. Please request a new code.';
}

app.post('/api/auth/verify-reset-code', async (req, res) => {
  const { email, code } = req.body || {};
  if (typeof email !== 'string' || !isValidEmail(email.trim()) || !isValidResetCodeFormat(code)) {
    return res.status(400).json({ error: 'Enter your email and the 6-digit code.' });
  }
  try {
    const { result, row } = await checkCodeForEmail(email, code);
    if (result !== 'ok') return res.status(400).json({ error: resetCodeError(result, row) });
    res.json({ message: 'Code verified. You can now set a new password.' });
  } catch (err) {
    console.error('Verify reset code error:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Step 3: set the new password (the code is checked again here)
app.post('/api/auth/reset-password', async (req, res) => {
  const { email, code, newPassword } = req.body || {};
  if (typeof email !== 'string' || !isValidEmail(email.trim()) || !isValidResetCodeFormat(code)) {
    return res.status(400).json({ error: 'Enter your email and the 6-digit code.' });
  }
  if (!newPassword || !isValidPassword(newPassword)) {
    return res.status(400).json({
      error: 'Password must be at least 8 characters long and include an uppercase letter, lowercase letter, number, and special character.'
    });
  }

  try {
    const { result, user, row } = await checkCodeForEmail(email, code);
    if (result !== 'ok') return res.status(400).json({ error: resetCodeError(result, row) });

    // Mark the code used first so it can't be reused if two requests arrive together
    const [marked] = await db.query('UPDATE password_resets SET used_at = NOW() WHERE id = ? AND used_at IS NULL', [row.id]);
    if (marked.affectedRows !== 1) {
      return res.status(400).json({ error: resetCodeError('used', row) });
    }
    // New password, and sign out every existing session
    await db.query('UPDATE users SET password_hash = ?, session_token = NULL WHERE id = ?', [hashPassword(newPassword), user.id]);
    await auditUser(user, 'Reset password', 'Account', user.role === 'system_admin' ? null : user.id);
    res.json({ message: 'Password reset successfully! You can now sign in with your new password.' });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// --- ADMIN API ---

app.get('/api/admin/me', isAdmin, async (req, res) => {
  res.json({
    id: req.user.id,
    username: req.user.username,
    displayName: req.user.display_name || req.user.username,
    profilePic: req.user.profile_pic || null,
    // Real account details for the admin profile page (Manila calendar dates)
    createdAt: req.user.created_at ? getManilaDateStr(new Date(req.user.created_at)) : null,
    lastLoginDate: req.user.last_login_date || null,
    sessionIp: String(req.ip || '').replace(/^::ffff:/, '') || null
  });
});

app.put('/api/admin/profile', isAdmin, async (req, res) => {
  const { displayName, profilePic } = req.body;
  if (displayName !== undefined && (typeof displayName !== 'string' || !displayName.trim() || displayName.trim().length > 100)) {
    return res.status(400).json({ error: 'Display name must be between 1 and 100 characters.' });
  }
  if (profilePic !== undefined && profilePic !== null && (typeof profilePic !== 'string' || !profilePic.startsWith('data:image/'))) {
    return res.status(400).json({ error: 'Profile photo must be a valid image.' });
  }

  try {
    if (displayName !== undefined && profilePic !== undefined) {
      await db.query('UPDATE users SET display_name = ?, profile_pic = ? WHERE id = ?', [displayName.trim(), profilePic, req.user.id]);
    } else if (displayName !== undefined) {
      await db.query('UPDATE users SET display_name = ? WHERE id = ?', [displayName.trim(), req.user.id]);
    } else if (profilePic !== undefined) {
      await db.query('UPDATE users SET profile_pic = ? WHERE id = ?', [profilePic, req.user.id]);
    }
    res.json({ message: 'Profile updated.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/admin/profile/password', isAdmin, async (req, res) => {
  const currentPassword = req.body.current;
  const newPassword = req.body.new;
  if (!currentPassword || !isValidPassword(newPassword)) {
    return res.status(400).json({ error: 'Enter your current password and a new password with uppercase, lowercase, a number, a special character, and at least 8 characters.' });
  }

  try {
    if (!(await checkCurrentPassword(req.user.id, currentPassword))) return res.status(400).json({ error: 'Current password does not match.' });
    await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(newPassword), req.user.id]);
    res.json({ message: 'Password changed successfully.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/auth/logout', isAdmin, async (req, res) => {
  try {
    await db.query('UPDATE users SET session_token = NULL WHERE id = ?', [req.user.id]);
    res.json({ message: 'Signed out.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/admin/users', isAdmin, async (req, res) => {
  const page = adminPage(req.query.page);
  const pageSize = Math.min(100, Math.max(1, adminPage(req.query.pageSize, 10)));
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '');
  if (status && !['active', 'inactive'].includes(status)) {
    return res.status(400).json({ error: 'Status must be active or inactive.' });
  }

  try {
    const conditions = ["role = 'end_user'"];
    const values = [];
    if (status) {
      conditions.push('status = ?');
      values.push(status);
    }
    if (q) {
      const idSearch = q.replace(/^U-/i, '').replace(/^0+/, '');
      conditions.push('(username LIKE ? OR email LIKE ? OR display_name LIKE ? OR CAST(id AS CHAR) LIKE ?)');
      values.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${idSearch || '0'}%`);
    }

    const where = conditions.join(' AND ');
    const userSort = { id: 'id', username: 'username', registered: 'created_at', status: 'status' };
    const sortColumn = userSort[String(req.query.sort || '')] || 'created_at';
    const sortDir = String(req.query.dir || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const [[count]] = await db.query(`SELECT COUNT(*) AS total FROM users WHERE ${where}`, values);
    const [rows] = await db.query(
      `SELECT id, username, status, status_reason AS statusReason,
              DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS registered
       FROM users WHERE ${where} ORDER BY ${sortColumn} ${sortDir}, id ${sortDir} LIMIT ? OFFSET ?`,
      [...values, pageSize, page * pageSize]
    );

    res.json({
      total: Number(count.total),
      page,
      pageSize,
      rows: rows.map((row) => ({ ...row, accountId: accountId(row.id) }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin creates an end-user account. The admin never sets the password: the user gets an
// email with a code (valid 24 hours) and chooses their own password on the reset page.
app.post('/api/admin/users', isAdmin, async (req, res) => {
  const { fullName, email, username } = req.body || {};
  if (typeof fullName !== 'string' || !isValidFullName(fullName.trim())) {
    return res.status(400).json({ error: 'Full name must be 2–100 characters and contain only letters, spaces, periods, apostrophes, and hyphens.' });
  }
  if (typeof email !== 'string' || !isValidEmail(email.trim())) {
    return res.status(400).json({ error: 'Please enter a valid email address (e.g. name@example.com).' });
  }
  if (typeof username !== 'string' || !isValidUsername(username.trim())) {
    return res.status(400).json({ error: 'Username must be 4–20 characters and contain only letters, numbers, and underscores.' });
  }

  const name = fullName.trim().replace(/\s+/g, ' ');
  const cleanEmail = email.trim().toLowerCase();
  const cleanUsername = username.trim();
  let created;
  try {
    // Random password nobody knows: the account can't be signed into until the user sets one
    [created] = await db.query(
      'INSERT INTO users (username, password_hash, display_name, email, role, status, login_streak) VALUES (?, ?, ?, ?, "end_user", "active", 1)',
      [cleanUsername, hashPassword(crypto.randomBytes(32).toString('hex')), name, cleanEmail]
    );
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        error: String(err.sqlMessage || err.message).includes('email')
          ? 'That email is already registered to another account.'
          : 'That username is already taken. Please choose another.'
      });
    }
    return res.status(500).json({ error: err.message });
  }

  const userId = created.insertId;
  await writeAuditLog({ actorId: req.user.id, actorRole: req.user.role, action: 'Create account', module: 'Account', recordId: userId, reason: `Created by admin for ${cleanEmail}` });

  // Setup code + welcome email
  let emailSent = false;
  try {
    const code = generateResetCode();
    await db.query(
      'INSERT INTO password_resets (user_id, code_hash, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR))',
      [userId, hashResetCode(code), SETUP_CODE_TTL_HOURS]
    );
    const base = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
    const setupUrl = `${base.replace(/\/$/, '')}/forgot-password.html?setup=1&email=${encodeURIComponent(cleanEmail)}`;
    const result = await sendMail({ to: cleanEmail, ...setupEmail({ name, username: cleanUsername, code, setupUrl }) });
    emailSent = result.delivered;
  } catch (mailErr) {
    console.error('Welcome email failed:', mailErr.message);
  }

  res.status(201).json({
    message: emailSent
      ? `Account ${accountId(userId)} created. We emailed ${cleanEmail} a code to set their password.`
      : `Account ${accountId(userId)} created, but the welcome email could not be sent. Ask the user to use "Forgot password?" on the sign-in page to set their password.`,
    emailSent,
    user: { id: userId, accountId: accountId(userId), username: cleanUsername }
  });
});

// Full details for one end-user account (profile, activity totals, recent account events)
app.get('/api/admin/users/:id', isAdmin, async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid account ID.' });
  try {
    const [users] = await db.query(
      `SELECT id, username, display_name, email, status, status_reason,
              DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS registered,
              DATE_FORMAT(last_login_date, '%Y-%m-%d') AS last_login,
              login_streak, daily_limit_kwh, monthly_goal_kwh
       FROM users WHERE id = ? AND role = 'end_user'`,
      [id]
    );
    if (!users.length) return res.status(404).json({ error: 'End-user account not found.' });
    const u = users[0];

    const [[apps]] = await db.query(
      'SELECT SUM(is_archived = 0) AS active, SUM(is_archived = 1) AS archived FROM appliances WHERE user_id = ?', [id]
    );
    const [[usage]] = await db.query(
      `SELECT COUNT(*) AS records, COUNT(DISTINCT usage_date) AS days,
              COALESCE(SUM(estimated_kwh), 0) AS kwh, COALESCE(SUM(estimated_cost), 0) AS cost,
              DATE_FORMAT(MAX(usage_date), '%Y-%m-%d') AS last_usage
       FROM usage_logs WHERE user_id = ? AND is_voided = 0`,
      [id]
    );
    const [[badges]] = await db.query('SELECT COUNT(*) AS earned FROM user_achievements WHERE user_id = ?', [id]);

    let activity = [];
    const auditCols = await getAdminAuditSchema();
    if (auditCols.has('actor_id')) {
      [activity] = await db.query(
        `SELECT DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS at, actor_role AS actorRole, action,
                affected_module AS module, outcome, reason
         FROM audit_logs
         WHERE actor_id = ? OR (affected_module = 'Account' AND affected_record_id = ?)
         ORDER BY id DESC LIMIT 8`,
        [id, id]
      );
    }

    res.json({
      id: u.id,
      accountId: accountId(u.id),
      username: u.username,
      fullName: u.display_name || null,
      email: u.email || null,
      status: u.status,
      statusReason: u.status_reason || null,
      registered: u.registered,
      lastLogin: u.last_login || null,
      loginStreak: Number(u.login_streak || 0),
      dailyLimitKwh: Number(u.daily_limit_kwh || 0),
      monthlyGoalKwh: Number(u.monthly_goal_kwh || 0),
      appliances: { active: Number(apps.active || 0), archived: Number(apps.archived || 0) },
      usage: {
        records: Number(usage.records || 0),
        daysLogged: Number(usage.days || 0),
        totalKwh: Number(usage.kwh || 0),
        totalCost: Number(usage.cost || 0),
        lastUsageDate: usage.last_usage || null
      },
      badgesEarned: Number(badges.earned || 0),
      recentActivity: activity
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/admin/users/:id/status', isAdmin, async (req, res) => {
  const { status, reason } = req.body;
  if (!['active', 'inactive'].includes(status)) return res.status(400).json({ error: 'Status must be active or inactive.' });
  if (typeof reason !== 'string' || reason.trim().length < 5) return res.status(400).json({ error: 'A reason of at least 5 characters is required.' });

  try {
    const [users] = await db.query('SELECT id, username, status FROM users WHERE id = ? AND role = "end_user"', [req.params.id]);
    if (!users.length) return res.status(404).json({ error: 'End-user account not found.' });
    const user = users[0];
    if (user.status === status) return res.status(400).json({ error: `Account is already ${status}.` });

    await db.query(
      `UPDATE users SET status = ?, status_reason = ?,
       session_token = CASE WHEN ? = 'inactive' THEN NULL ELSE session_token END WHERE id = ?`,
      [status, reason.trim(), status, user.id]
    );
    await writeAuditLog({
      actorId: req.user.id,
      actorRole: req.user.role,
      action: status === 'inactive' ? 'Deactivate account' : 'Activate account',
      module: 'Account',
      recordId: user.id,
      reason: reason.trim()
    });
    res.json({ message: `Account ${status}.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function getAdminAuditSchema() {
  const [columns] = await db.query(`
    SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_logs'
  `);
  return new Set(columns.map((column) => column.COLUMN_NAME));
}

app.get('/api/admin/audit', isAdmin, async (req, res) => {
  const page = adminPage(req.query.page);
  const pageSize = Math.min(100, Math.max(1, adminPage(req.query.pageSize, 10)));
  const schema = await getAdminAuditSchema();
  const modern = schema.has('actor_id');
  if (!modern && !schema.has('actor_user_id')) return res.status(500).json({ error: 'Unsupported audit_logs schema.' });

  const timeColumn = modern ? 'created_at' : 'occurred_at';
  const moduleColumn = modern ? 'affected_module' : 'module';
  const actorColumn = modern ? 'actor_id' : 'actor_user_id';
  // Every column is qualified with the table name: audit_logs is joined to users,
  // and both tables have a created_at column (this was the "ambiguous" error).
  const timeSql = `audit_logs.${timeColumn}`;
  const moduleSql = `audit_logs.${moduleColumn}`;
  const actorName = modern ? 'COALESCE(u.username, "System")' : 'COALESCE(u.username, audit_logs.actor_label, "System")';
  const conditions = [];
  const values = [];
  const module = String(req.query.module || '');
  const date = String(req.query.date || (req.query.range === '7' ? '7days' : 'all'));
  const action = String(req.query.action || '');
  const search = String(req.query.search || '').trim().slice(0, 100);
  const outcome = String(req.query.outcome || '');
  const allowedModules = ['Account', 'Achievement', 'Rate', 'Recommendation', 'Usage'];
  const moduleValues = modern
    ? { Account: ['Account'], Achievement: ['Achievement'], Rate: ['Rate'], Recommendation: ['Recommendation'], Usage: ['Usage'] }
    : { Account: ['auth', 'user_management'], Achievement: ['achievement_management'], Rate: ['rate_management'], Recommendation: ['recommendations'], Usage: ['usage'] };

  if (module && !allowedModules.includes(module)) return res.status(400).json({ error: 'Invalid audit module.' });
  if (module) {
    const choices = moduleValues[module];
    conditions.push(`${moduleSql} IN (${choices.map(() => '?').join(', ')})`);
    values.push(...choices);
  }
  if (action) {
    conditions.push('audit_logs.action = ?');
    values.push(action);
  }
  if (search) {
    // Free-text search across actor, action, module, affected record and reason.
    const like = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    const recordSql = modern ? 'audit_logs.affected_record_id' : 'audit_logs.entity_id';
    conditions.push(`(${actorName} LIKE ? OR audit_logs.action LIKE ? OR ${moduleSql} LIKE ? OR CAST(${recordSql} AS CHAR) LIKE ? OR audit_logs.reason LIKE ?)`);
    values.push(like, like, like, like, like);
  }
  if (outcome) {
    if (!['SUCCESS', 'FAILED', 'FLAGGED'].includes(outcome)) return res.status(400).json({ error: 'Invalid audit outcome.' });
    conditions.push(modern ? 'audit_logs.outcome = ?' : 'UPPER(audit_logs.outcome) = ?');
    values.push(modern
      ? (outcome === 'SUCCESS' ? 'SUCCESS' : 'FAILURE')
      : ({ SUCCESS: 'SUCCESS', FAILED: 'FAILURE', FLAGGED: 'DENIED' })[outcome]);
  }
  if (date === 'today') {
    conditions.push(`DATE(${timeSql}) = ?`);
    values.push(getManilaDateStr());
  } else if (date === '7days' || date === '30days') {
    const days = date === '7days' ? 7 : 30;
    conditions.push(`${timeSql} >= DATE_SUB(CURRENT_TIMESTAMP, INTERVAL ? DAY)`);
    values.push(days);
  } else if (date !== 'all') {
    return res.status(400).json({ error: 'Invalid audit date range.' });
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const auditSort = { ts: timeSql, actor: 'actor_name', module: moduleSql, action: 'audit_logs.action', outcome: 'audit_logs.outcome' };
  const sortSql = auditSort[String(req.query.sort || '')] || timeSql;
  const sortDir = String(req.query.dir || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const recordId = modern ? 'audit_logs.affected_record_id' : 'audit_logs.entity_id';

  try {
    const [[count]] = await db.query(`SELECT COUNT(*) AS total FROM audit_logs LEFT JOIN users u ON u.id = audit_logs.${actorColumn} ${where}`, values);
    const [rows] = await db.query(
      `SELECT audit_logs.id, DATE_FORMAT(${timeSql}, '%Y-%m-%d %H:%i:%s') AS ts, ${actorName} AS actor_name,
              ${moduleSql} AS raw_module, audit_logs.action, ${recordId} AS raw_record_id,
              audit_logs.outcome, audit_logs.reason
       FROM audit_logs LEFT JOIN users u ON u.id = audit_logs.${actorColumn}
       ${where} ORDER BY ${sortSql} ${sortDir}, audit_logs.id ${sortDir} LIMIT ? OFFSET ?`,
      [...values, pageSize, page * pageSize]
    );
    const [[moduleOptions], [actionOptions]] = await Promise.all([
      db.query(`SELECT DISTINCT ${moduleSql} AS value FROM audit_logs ORDER BY value`),
      db.query('SELECT DISTINCT audit_logs.action AS value FROM audit_logs ORDER BY value')
    ]);
    res.json({
      total: Number(count.total),
      page,
      pageSize,
      rows: rows.map((row) => {
        const shownModule = adminModule(row.raw_module);
        const rawId = row.raw_record_id == null ? '' : String(row.raw_record_id);
        return {
          id: row.id,
          ts: row.ts,
          actor_name: row.actor_name,
          module: shownModule,
          action: row.action,
          record_label: shownModule === 'Account' && rawId ? accountId(rawId) : rawId,
          outcome: adminOutcome(row.outcome),
          reason: row.reason
        };
      }),
      options: {
        modules: [...new Set(moduleOptions.map((item) => adminModule(item.value)))],
        actions: actionOptions.map((item) => item.value)
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Latest saved carbon emission factor (falls back to CARBON_EMISSION_FACTOR from .env).
async function getCarbonFactorRecord() {
  try {
    const [rows] = await db.query(
      `SELECT factor, source, coverage,
              DATE_FORMAT(period_start, '%Y-%m-%d') AS period_start,
              DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS updated
       FROM emission_factors ORDER BY id DESC LIMIT 1`
    );
    if (rows.length) return { ...rows[0], factor: Number(rows[0].factor) };
  } catch (err) {
    console.error('Carbon factor lookup error:', err.message);
  }
  return { factor: CARBON_FACTOR, source: 'Configured emission factor', coverage: 'Philippines', period_start: null, updated: null };
}

app.put('/api/admin/carbon-factor', isAdmin, async (req, res) => {
  const factor = Math.round(Number(req.body.factor) * 10000) / 10000;
  const source = String(req.body.source || '').trim().replace(/\s+/g, ' ');
  const coverage = String(req.body.coverage || '').trim().replace(/\s+/g, ' ') || 'Philippines';

  if (!Number.isFinite(factor) || factor <= 0 || factor > 5) {
    return res.status(400).json({ error: 'Emission factor must be a number greater than 0 and not more than 5 kg CO₂/kWh.' });
  }
  if (source.length < 3 || source.length > 150) {
    return res.status(400).json({ error: 'Source reference must be 3–150 characters.' });
  }
  if (coverage.length > 100) {
    return res.status(400).json({ error: 'Geographic coverage must be 100 characters or fewer.' });
  }

  try {
    const current = await getCarbonFactorRecord();
    if (factor === Number(current.factor) && source === current.source && coverage === current.coverage) {
      return res.status(400).json({ error: 'Nothing changed. Edit the factor, source, or coverage before saving.' });
    }
    const [result] = await db.query(
      'INSERT INTO emission_factors (factor, source, coverage, period_start, updated_by) VALUES (?, ?, ?, ?, ?)',
      [factor, source, coverage, getManilaDateStr(), req.user.id]
    );
    await auditUser(req.user, 'Update carbon emission factor', 'Rate', result.insertId,
      `${Number(current.factor).toFixed(4)} → ${factor.toFixed(4)} kg CO₂/kWh · ${source}`);
    res.json({ message: 'Carbon emission factor updated.', factor });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get(['/api/admin/rates', '/api/admin/rates/overview'], isAdmin, async (req, res) => {
  try {
    const [rates] = await db.query(
      `SELECT id, rate_per_kwh AS rate, rate_basis AS basis, source,
              DATE_FORMAT(effective_start, '%Y-%m-%d') AS start,
              DATE_FORMAT(effective_end, '%Y-%m-%d') AS end,
              DATE_FORMAT(retrieved_at, '%Y-%m-%d %H:%i:%s') AS retrieved, is_active, is_provisional
       FROM rates ORDER BY effective_start DESC, id DESC`
    );
    const current = rates.find((rate) => rate.is_active) || rates[0] || null;
    const history = rates.map((rate, index) => {
      const start = String(rate.start).slice(0, 10);
      const end = rate.end ? String(rate.end).slice(0, 10) : null;
      return {
        v: `v${rates.length - index}`,
        rate: `₱${Number(rate.rate).toFixed(2)}`,
        basis: rate.basis,
        ref: rate.source,
        retrieved: rate.retrieved,
        period: end ? `${start} – ${end}` : `${start} onward`,
        status: rate.id !== (current && current.id) ? 'Archived' : Number(rate.is_provisional) ? 'Provisional' : 'Active'
      };
    });
    const [attemptRows] = await db.query(
      `SELECT DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS ts, trigger_type, outcome,
              rate_month, error_code, detail
       FROM meralco_api_attempts ORDER BY id DESC LIMIT 20`
    );
    const attempts = attemptRows.map((attempt) => ({
      ts: attempt.ts,
      trigger: attempt.trigger_type === 'admin_retry' ? 'Admin retry' : attempt.trigger_type === 'startup' ? 'Startup' : 'Scheduled',
      outcome: attempt.outcome === 'SUCCESS' ? 'Success' : 'Failed',
      detail: attempt.detail || attempt.error_code || 'No details recorded.'
    }));
    const latestAttempt = attemptRows[0] || null;
    const lastSuccess = attemptRows.find((attempt) => attempt.outcome === 'SUCCESS') || null;
    const errors = latestAttempt && latestAttempt.outcome === 'FAILURE'
      ? attemptRows.findIndex((attempt) => attempt.outcome === 'SUCCESS') < 0
        ? attemptRows.length
        : attemptRows.findIndex((attempt) => attempt.outcome === 'SUCCESS')
      : 0;
    const error = latestAttempt && latestAttempt.outcome === 'FAILURE' ? {
      code: latestAttempt.error_code || 'MERALCO_API_ERROR',
      date: latestAttempt.ts,
      title: 'The latest rate retrieval did not complete',
      desc: latestAttempt.detail || 'The stored rate was kept; no invalid data was saved.',
      checks: [
        { label: 'Rate refresh completed successfully', pass: false },
        { label: 'Existing stored rate remains available', pass: Boolean(current) },
        { label: 'Unverified rate was not stored', pass: true }
      ]
    } : null;
    const retrieved = current ? current.retrieved : null;
    const carbonRecord = await getCarbonFactorRecord();
    res.json({
      current: current ? {
        rate: Number(current.rate),
        basis: current.basis,
        ref: current.source,
        retrieved,
        period: current.end ? `${String(current.start).slice(0, 10)} – ${String(current.end).slice(0, 10)}` : `${String(current.start).slice(0, 10)} onward`,
        status: Number(current.is_provisional) ? 'Provisional' : 'Active'
      } : null,
      health: {
        status: latestAttempt && latestAttempt.outcome === 'FAILURE'
          ? 'Failed'
          : current && Number(current.is_provisional) ? 'Provisional' : current ? 'Active' : 'Unavailable',
        badge: latestAttempt && latestAttempt.outcome === 'FAILURE'
          ? 'Last attempt failed'
          : current && Number(current.is_provisional) ? 'Using provisional rate' : latestAttempt ? 'API connected' : current ? 'Rate data available' : 'No rate recorded',
        lastAttempt: latestAttempt ? `${latestAttempt.outcome === 'SUCCESS' ? 'Success' : 'Failed'} - ${latestAttempt.ts}` : 'No retrieval attempts recorded',
        lastSuccess: lastSuccess ? lastSuccess.ts : 'No successful retrieval recorded',
        errors,
        stored: current ? `₱${Number(current.rate).toFixed(2)}/kWh` : 'No rate stored'
      },
      error,
      attempts,
      history,
      carbon: {
        factor: carbonRecord.factor,
        src: carbonRecord.source,
        geo: carbonRecord.coverage,
        period: carbonRecord.period_start ? `${carbonRecord.period_start} onward` : 'Current configuration',
        updated: carbonRecord.updated || 'Current configuration'
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/rates/retry', isAdmin, async (req, res) => {
  const result = await refreshMeralcoRate('admin_retry', req.user.id);
  await writeAuditLog({
    actorId: req.user.id,
    actorRole: req.user.role,
    action: 'Retry Meralco rate retrieval',
    module: 'Rate',
    recordId: result.attemptId,
    outcome: result.success ? 'SUCCESS' : 'FAILURE',
    reason: result.success ? result.warning : result.error
  });
  if (!result.success) return res.status(502).json({ error: result.error });
  res.json({
    message: `Meralco rate refreshed for ${result.period}.`,
    rate: result.rate,
    period: result.period,
    warning: result.warning
  });
});

// Achievement data shared by the dashboard and the Achievements page, so the counts always match.
const ACHIEVEMENT_CRITERIA = {
  STREAK_DAYS: { label: 'Consecutive recording days', unit: 'days', period: false },
  LOG_COUNT: { label: 'Valid daily usage records', unit: 'records', period: false },
  MONTHLY_GOAL: { label: 'Consumption within goal', unit: '% of goal', period: true },
  ENERGY_REDUCTION: { label: 'Reduction vs. previous complete period', unit: '% reduction', period: true },
  UNDER_DAILY_LIMIT: { label: 'Recorded usage under daily limit', unit: 'days', period: false }
};

async function loadAchievementRows() {
  await ensureAchievementColumns();
  const [rows] = await db.query(`
    SELECT a.id, a.title, a.description, a.icon, a.criteria_type, a.target_value, a.is_active,
           a.version, a.measurement_period,
           DATE_FORMAT(COALESCE(a.effective_from, DATE(a.created_at)), '%Y-%m-%d') AS effective_from,
           COUNT(u.id) AS earned
    FROM achievements a
    LEFT JOIN user_achievements ua ON ua.achievement_id = a.id
    LEFT JOIN users u ON u.id = ua.user_id AND u.role = 'end_user'
    GROUP BY a.id, a.title, a.description, a.icon, a.criteria_type, a.target_value, a.is_active,
             a.version, a.measurement_period, a.effective_from, a.created_at
    ORDER BY a.id
  `);
  return rows;
}

app.get('/api/admin/achievements', isAdmin, async (req, res) => {
  try {
    const rows = await loadAchievementRows();
    res.json({
      criteria: ACHIEVEMENT_CRITERIA,
      periods: ['Calendar month', 'Not required'],
      items: rows.map((row) => {
        const criteria = ACHIEVEMENT_CRITERIA[row.criteria_type];
        let target = Number(row.target_value);
        // The seeded goal badge stores 1 meaning "100% of goal"
        if (row.criteria_type === 'MONTHLY_GOAL') target = Math.round(target * 100); // stored as a fraction (1.00 = 100%)
        return {
          id: row.id,
          title: row.title,
          description: row.description,
          icon: row.icon,
          criteriaType: row.criteria_type,
          targetValue: target,
          measurementPeriod: criteria && criteria.period ? 'Calendar month' : 'Not required',
          effectiveFrom: row.effective_from,
          version: Number(row.version) || 1,
          active: Boolean(row.is_active),
          earned: Number(row.earned)
        };
      })
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const ACHIEVEMENT_ICONS = {
  STREAK_DAYS: '📅', LOG_COUNT: '🌱', MONTHLY_GOAL: '🏆', ENERGY_REDUCTION: '📉', UNDER_DAILY_LIMIT: '💡'
};
const ACHIEVEMENT_PERIODS = ['Calendar month', 'Not required'];

function validateAchievementBody(body) {
  const title = String(body.title || '').trim().replace(/\s+/g, ' ');
  const description = String(body.description || '').trim().replace(/\s+/g, ' ');
  const criteriaType = String(body.criteriaType || '');
  const target = Number(body.targetValue);
  if (title.length < 3 || title.length > 100) return { error: 'Title must be 3–100 characters.' };
  if (description.length < 5 || description.length > 255) return { error: 'Description must be 5–255 characters.' };
  if (!ACHIEVEMENT_CRITERIA[criteriaType]) return { error: 'Choose a valid criteria type.' };
  if (!Number.isFinite(target) || target <= 0 || target > 10000) return { error: 'Target value must be a positive number.' };

  const criteria = ACHIEVEMENT_CRITERIA[criteriaType];
  const period = criteria.period
    ? (ACHIEVEMENT_PERIODS.includes(body.measurementPeriod) && body.measurementPeriod !== 'Not required' ? body.measurementPeriod : 'Calendar month')
    : 'Not required';
  const today = getManilaDateStr();
  const effectiveFrom = /^\d{4}-\d{2}-\d{2}$/.test(String(body.effectiveFrom || '')) && body.effectiveFrom >= today
    ? body.effectiveFrom : today;
  // "Consumption within goal" is stored as a fraction (1.00 = 100% of goal)
  const stored = criteriaType === 'MONTHLY_GOAL' ? Math.round(target) / 100 : Math.round(target * 100) / 100;
  const iconPath = /^IMG\/badges\/[A-Za-z0-9._-]+\.(png|jpe?g|webp)$/.test(String(body.iconPath || '')) ? String(body.iconPath) : '';
  return { title, description, criteriaType, period, effectiveFrom, stored, iconPath };
}

// Uploads a badge image (sent as a data URL) and returns the path to store as the badge icon
app.post('/api/admin/achievements/icon', isAdmin, async (req, res) => {
  const match = /^data:(image\/(png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.dataUrl || ''));
  if (!match) return res.status(400).json({ error: 'Use a PNG, JPG or WebP image for the badge.' });
  const buffer = Buffer.from(match[3], 'base64');
  if (!buffer.length || buffer.length > 5 * 1024 * 1024) return res.status(400).json({ error: 'Badge image must be 5 MB or smaller.' });
  const ext = { png: 'png', jpeg: 'jpg', webp: 'webp' }[match[2]];
  const fsp = require('fs/promises');
  const dir = path.join(__dirname, 'public', 'IMG', 'badges');
  const name = `badge-${Date.now()}.${ext}`;
  try {
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, name), buffer);
    res.json({ path: `IMG/badges/${name}` });
  } catch (err) {
    console.error('Badge upload error:', err);
    res.status(500).json({ error: 'Could not save the badge image.' });
  }
});

app.post('/api/admin/achievements', isAdmin, async (req, res) => {
  const a = validateAchievementBody(req.body);
  if (a.error) return res.status(400).json({ error: a.error });
  try {
    await ensureAchievementColumns();
    const [dupe] = await db.query('SELECT id FROM achievements WHERE LOWER(title) = LOWER(?)', [a.title]);
    if (dupe.length) return res.status(409).json({ error: 'An achievement with that title already exists.' });

    const baseCode = a.title.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'ACHIEVEMENT';
    let code = baseCode;
    for (let n = 2; ; n++) {
      const [taken] = await db.query('SELECT id FROM achievements WHERE code = ?', [code]);
      if (!taken.length) break;
      code = `${baseCode}_${n}`;
    }
    const [result] = await db.query(
      `INSERT INTO achievements (code, title, description, icon, criteria_type, target_value, measurement_period, effective_from, version, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`,
      [code, a.title, a.description, a.iconPath || ACHIEVEMENT_ICONS[a.criteriaType] || '🏆', a.criteriaType, a.stored, a.period, a.effectiveFrom]
    );
    await snapshotAchievementVersion(result.insertId, req.user.id);
    await auditUser(req.user, 'Create achievement', 'Achievement', result.insertId, a.title);
    res.status(201).json({ id: result.insertId, message: 'Achievement created.' });
  } catch (err) {
    console.error('Create achievement error:', err);
    res.status(500).json({ error: 'Could not save the achievement: ' + err.message });
  }
});

app.put('/api/admin/achievements/:id', isAdmin, async (req, res) => {
  const a = validateAchievementBody(req.body);
  if (a.error) return res.status(400).json({ error: a.error });
  try {
    await ensureAchievementColumns();
    const [rows] = await db.query('SELECT * FROM achievements WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Achievement not found.' });
    const cur = rows[0];

    const [dupe] = await db.query('SELECT id FROM achievements WHERE LOWER(title) = LOWER(?) AND id <> ?', [a.title, cur.id]);
    if (dupe.length) return res.status(409).json({ error: 'Another achievement already uses that title.' });

    const unchanged = cur.title === a.title && cur.description === a.description
      && cur.criteria_type === a.criteriaType && Number(cur.target_value) === a.stored
      && cur.measurement_period === a.period && (!a.iconPath || a.iconPath === cur.icon);
    if (unchanged) return res.status(400).json({ error: 'Nothing changed. Edit the achievement before saving.' });

    const criteriaChanged = cur.criteria_type !== a.criteriaType || Number(cur.target_value) !== a.stored
      || cur.measurement_period !== a.period;
    await db.query(
      `UPDATE achievements
       SET title = ?, description = ?, criteria_type = ?, target_value = ?, measurement_period = ?,
           effective_from = ?, version = version + ?
       WHERE id = ?`,
      [a.title, a.description, a.criteriaType, a.stored, a.period, a.effectiveFrom, criteriaChanged ? 1 : 0, cur.id]
    );
    if (a.iconPath && a.iconPath !== cur.icon) {
      await db.query('UPDATE achievements SET icon = ? WHERE id = ?', [a.iconPath, cur.id]);
    }
    await snapshotAchievementVersion(cur.id, req.user.id);
    await auditUser(req.user, 'Edit achievement criteria', 'Achievement', cur.id, a.title);
    res.json({ message: 'Achievement updated.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Version history of one achievement, newest first, with how many users earned the badge under each version
app.get('/api/admin/achievements/:id/versions', isAdmin, async (req, res) => {
  try {
    await ensureAchievementColumns();
    const [rows] = await db.query(
      `SELECT v.version, v.title, v.description, v.criteria_type, v.target_value, v.measurement_period,
              DATE_FORMAT(v.effective_from, '%Y-%m-%d') AS effective_from, v.created_at,
              COALESCE(u.display_name, u.username) AS changed_by,
              (SELECT COUNT(*) FROM user_achievements ua
                 JOIN users eu ON eu.id = ua.user_id AND eu.role = 'end_user'
                WHERE ua.achievement_id = v.achievement_id AND ua.achievement_version = v.version) AS earned
       FROM achievement_versions v
       LEFT JOIN users u ON u.id = v.changed_by
       WHERE v.achievement_id = ?
       ORDER BY v.version DESC`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Achievement not found.' });
    res.json({
      items: rows.map((row) => {
        const criteria = ACHIEVEMENT_CRITERIA[row.criteria_type];
        let target = Number(row.target_value);
        if (row.criteria_type === 'MONTHLY_GOAL') target = Math.round(target * 100); // stored as a fraction (1.00 = 100%)
        return {
          version: Number(row.version),
          title: row.title,
          description: row.description,
          criteriaType: row.criteria_type,
          targetValue: target,
          measurementPeriod: criteria && criteria.period ? row.measurement_period : 'Not required',
          effectiveFrom: row.effective_from,
          savedAt: row.created_at,
          changedBy: row.changed_by || null,
          earned: Number(row.earned)
        };
      })
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/admin/achievements/:id/status', isAdmin, async (req, res) => {
  if (typeof req.body.active !== 'boolean') return res.status(400).json({ error: 'Status must be active or inactive.' });
  try {
    const [rows] = await db.query('SELECT id, title, is_active FROM achievements WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Achievement not found.' });
    if (Boolean(rows[0].is_active) === req.body.active) {
      return res.status(400).json({ error: `Achievement is already ${req.body.active ? 'active' : 'inactive'}.` });
    }
    await db.query('UPDATE achievements SET is_active = ? WHERE id = ?', [req.body.active ? 1 : 0, rows[0].id]);
    await auditUser(req.user, req.body.active ? 'Activate achievement' : 'Deactivate achievement', 'Achievement', rows[0].id, rows[0].title);
    res.json({ message: req.body.active ? 'Achievement activated.' : 'Achievement deactivated.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/admin/dashboard', isAdmin, async (req, res) => {
  try {
    const [[counts]] = await db.query(`
      SELECT COUNT(*) AS total,
        SUM(status = 'active') AS active,
        SUM(status = 'inactive') AS inactive
      FROM users WHERE role = 'end_user'
    `);
    const [rates] = await db.query("SELECT rate_per_kwh AS rate, DATE_FORMAT(effective_start, '%Y-%m-%d') AS start FROM rates WHERE is_active = 1 ORDER BY effective_start DESC LIMIT 1");
    const schema = await getAdminAuditSchema();
    const modernAudit = schema.has('actor_id');
    const timeColumn = modernAudit ? 'created_at' : 'occurred_at';
    const actorColumn = modernAudit ? 'actor_id' : 'actor_user_id';
    const actorName = modernAudit ? "COALESCE(u.username, 'System')" : "COALESCE(u.username, audit_logs.actor_label, 'System')";
    const moduleColumn = modernAudit ? 'affected_module' : 'module';
    const recordColumn = modernAudit ? 'affected_record_id' : 'entity_id';
    // Latest activity from everyone: admins, end users and the system
    const [audit] = await db.query(
        `SELECT audit_logs.id, DATE_FORMAT(audit_logs.${timeColumn}, '%Y-%m-%d %H:%i:%s') AS ts, ${actorName} AS actor_name,
              audit_logs.${moduleColumn} AS raw_module, audit_logs.action,
              audit_logs.${recordColumn} AS raw_record_id, audit_logs.outcome, audit_logs.reason
       FROM audit_logs LEFT JOIN users u ON u.id = audit_logs.${actorColumn}
       ORDER BY audit_logs.${timeColumn} DESC, audit_logs.id DESC LIMIT 50`
    );

    // Same query as the Achievements page, so both always show the same numbers
    const achievementRows = await loadAchievementRows();
    const awards = achievementRows
      .map((row) => ({ title: row.title, active: Boolean(row.is_active), earned: Number(row.earned) }))
      .sort((a, b) => b.earned - a.earned || a.title.localeCompare(b.title));
    const activeAchievements = achievementRows.filter((row) => Number(row.is_active) === 1).length;
    const awarded = awards.reduce((sum, row) => sum + row.earned, 0);

    const auditRows = audit.map((row) => {
      const shownModule = adminModule(row.raw_module);
      const rawId = row.raw_record_id == null ? '' : String(row.raw_record_id);
      return {
        ts: row.ts,
        actor_name: row.actor_name,
        module: shownModule,
        action: row.action,
        record_label: shownModule === 'Account' && rawId ? accountId(rawId) : rawId,
        outcome: adminOutcome(row.outcome),
        change_summary: '',
        reason: row.reason
      };
    });
    res.json({
      today: getManilaDateStr(),
      users: { total: Number(counts.total), active: Number(counts.active || 0), inactive: Number(counts.inactive || 0) },
      achievements: { active: activeAchievements, awarded, awards },
      rate: rates.length ? { rate: Number(rates[0].rate), start: rates[0].start } : null,
      nextRate: null,
      rateLog: { attempts: [], conflicts: 0, lastSuccess: null },
      activity: auditRows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Reset streak calibration
app.post('/api/user/recalibrate-streak', authenticate, async (req, res) => {
  try {
    const todayManila = getManilaDateStr();
    await db.query('UPDATE users SET login_streak = 1, last_login_date = ? WHERE id = ?', [todayManila, req.user.id]);
    res.json({ message: 'Login streak calibrated to 1 day.', streak: 1 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update Profile & Targets
app.put('/api/user/profile', authenticate, async (req, res) => {
  const { profilePic, dailyLimitKwh, monthlyGoalKwh } = req.body;
  if (profilePic !== undefined && profilePic !== null && (typeof profilePic !== 'string' || !profilePic.startsWith('data:image/'))) {
    return res.status(400).json({ error: 'Profile photo must be a valid image.' });
  }
  const dailyLimit = dailyLimitKwh === undefined ? undefined : Number(dailyLimitKwh);
  const monthlyGoal = monthlyGoalKwh === undefined ? undefined : Number(monthlyGoalKwh);
  if ((dailyLimit !== undefined && (!Number.isFinite(dailyLimit) || dailyLimit <= 0))
    || (monthlyGoal !== undefined && (!Number.isFinite(monthlyGoal) || monthlyGoal <= 0))) {
    return res.status(400).json({ error: 'Daily and monthly energy targets must be positive numbers.' });
  }
  const nextDailyLimit = dailyLimit === undefined ? Number(req.user.daily_limit_kwh) : dailyLimit;
  const nextMonthlyGoal = monthlyGoal === undefined ? Number(req.user.monthly_goal_kwh) : monthlyGoal;
  if ((dailyLimit !== undefined || monthlyGoal !== undefined)
    && !isDailyLimitWithinMonthlyGoal(nextDailyLimit, nextMonthlyGoal)) {
    return res.status(400).json({ error: 'Daily limit cannot exceed the monthly goal.' });
  }
  try {
    if (profilePic !== undefined) {
      await db.query('UPDATE users SET profile_pic = ? WHERE id = ?', [profilePic, req.user.id]);
    }
    if (dailyLimit !== undefined) {
      await db.query('UPDATE users SET daily_limit_kwh = ? WHERE id = ?', [dailyLimit, req.user.id]);
    }
    if (monthlyGoal !== undefined) {
      await db.query('UPDATE users SET monthly_goal_kwh = ? WHERE id = ?', [monthlyGoal, req.user.id]);
    }
    if (dailyLimit !== undefined || monthlyGoal !== undefined) {
      await auditUser(req.user, 'Update consumption targets', 'Account', req.user.id,
        `Daily limit ${nextDailyLimit} kWh · monthly goal ${nextMonthlyGoal} kWh`);
    }
    if (profilePic !== undefined) await auditUser(req.user, 'Update profile photo', 'Account', req.user.id);
    res.json({ message: 'Profile updated successfully!' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Account details (username and email) for the signed-in user
app.get('/api/user/account', authenticate, async (req, res) => {
  res.json({
    username: req.user.username,
    email: req.user.email || '',
    displayName: req.user.display_name || req.user.username,
    createdAt: req.user.created_at || null
  });
});

app.put('/api/user/account', authenticate, async (req, res) => {
  const { username, email, currentPassword } = req.body;

  if (typeof username !== 'string' || !isValidUsername(username.trim())) {
    return res.status(400).json({
      error: 'Username must be 4–20 characters and contain only letters, numbers, and underscores.'
    });
  }
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (cleanEmail && !isValidEmail(cleanEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address (e.g. name@example.com).' });
  }
  if (typeof currentPassword !== 'string' || !currentPassword) {
    return res.status(400).json({ error: 'Enter your current password to save these changes.' });
  }

  try {
    if (!(await checkCurrentPassword(req.user.id, currentPassword))) {
      return res.status(400).json({ error: 'Current password does not match.' });
    }

    await db.query('UPDATE users SET username = ?, email = ? WHERE id = ?', [username.trim(), cleanEmail || null, req.user.id]);
    await writeAuditLog({ actorId: req.user.id, actorRole: req.user.role, action: 'Update account details', module: 'Account', recordId: req.user.id }).catch(() => {});
    res.json({ message: 'Account details updated!', username: username.trim(), email: cleanEmail });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      if (String(err.sqlMessage || err.message).includes('email')) {
        return res.status(409).json({ error: 'That email is already used by another account.' });
      }
      return res.status(409).json({ error: 'That username is already taken. Please choose another.' });
    }
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/user/password', authenticate, async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !isValidPassword(newPassword)) {
    return res.status(400).json({
      error: 'Enter your current password and a new password with uppercase, lowercase, a number, a special character, and at least 8 characters.'
    });
  }

  try {
    if (!(await checkCurrentPassword(req.user.id, currentPassword))) {
      return res.status(400).json({ error: 'Current password does not match.' });
    }

    const hashedNew = hashPassword(newPassword);
    await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [hashedNew, req.user.id]);
    await auditUser(req.user, 'Change password', 'Account', req.user.id);
    res.json({ message: 'Password changed successfully!' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- APPLIANCES CRUD ---

app.get('/api/appliances', authenticate, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT id, name, category, wattage, is_archived FROM appliances WHERE user_id = ? ORDER BY is_archived ASC, id DESC',
      [req.user.id]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/appliances', authenticate, async (req, res) => {
  try {
    const { name, category, wattage } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Appliance name is required' });

    const watts = Number(wattage);
    if (!isValidApplianceWattage(wattage)) {
      return res.status(400).json({ error: 'Wattage must be a positive number no greater than 10,000 W.' });
    }

    const cat = category && category.trim() ? category.trim() : 'General';
    const [result] = await db.query(
      'INSERT INTO appliances (user_id, name, category, wattage, is_archived) VALUES (?, ?, ?, ?, 0)',
      [req.user.id, name.trim(), cat, watts]
    );

    await auditUser(req.user, 'Add appliance', 'Usage', result.insertId, `${cat} appliance`);
    res.status(201).json({ id: result.insertId, message: 'Appliance saved successfully!' });
  } catch (err) {
    console.error('Error adding appliance:', err);
    res.status(500).json({ error: 'Database error: ' + err.message });
  }
});

app.put('/api/appliances/:id', authenticate, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim().replace(/\s+/g, ' ');
    const category = String(req.body.category || '').trim() || 'General';
    const { wattage } = req.body;

    if (!name) return res.status(400).json({ error: 'Appliance name is required' });
    if (name.length > 100) return res.status(400).json({ error: 'Appliance name must be 100 characters or fewer.' });
    if (category.length > 50) return res.status(400).json({ error: 'Category must be 50 characters or fewer.' });
    if (!isValidApplianceWattage(wattage)) {
      return res.status(400).json({ error: 'Wattage must be a positive number no greater than 10,000 W.' });
    }
    const watts = Number(wattage);

    const [rows] = await db.query(
      'SELECT name, category, wattage, is_archived FROM appliances WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Appliance not found' });
    if (Number(rows[0].is_archived) === 1) return res.status(409).json({ error: 'Restore this appliance before editing it.' });

    const before = rows[0];
    const changes = [];
    if (before.name !== name) changes.push(`name "${before.name}" -> "${name}"`);
    if (before.category !== category) changes.push(`category ${before.category} -> ${category}`);
    if (Number(before.wattage) !== watts) changes.push(`wattage ${Number(before.wattage)} W -> ${watts} W`);
    if (changes.length === 0) return res.status(400).json({ error: 'No changes to save.' });

    // Past usage records keep their own wattage_at_time, so history stays accurate.
    await db.query(
      'UPDATE appliances SET name = ?, category = ?, wattage = ? WHERE id = ? AND user_id = ?',
      [name, category, watts, req.params.id, req.user.id]
    );
    await auditUser(req.user, 'Edit appliance', 'Usage', Number(req.params.id), changes.join('; ').slice(0, 250));
    res.json({ message: 'Appliance updated successfully!' });
  } catch (err) {
    console.error('Error updating appliance:', err);
    res.status(500).json({ error: 'Database error: ' + err.message });
  }
});

app.put('/api/appliances/:id/archive', authenticate, async (req, res) => {
  try {
    const [result] = await db.query(
      'UPDATE appliances SET is_archived = 1 WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Appliance not found' });
    await auditUser(req.user, 'Archive appliance', 'Usage', Number(req.params.id));
    res.json({ message: 'Appliance archived successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/appliances/:id/restore', authenticate, async (req, res) => {
  try {
    const [result] = await db.query(
      'UPDATE appliances SET is_archived = 0 WHERE id = ? AND user_id = ? AND is_archived = 1',
      [req.params.id, req.user.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Archived appliance not found' });
    await auditUser(req.user, 'Restore appliance', 'Usage', Number(req.params.id));
    res.json({ message: 'Appliance restored successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- RATES & USAGE (Handles legacy rate_applied gracefully) ---

async function getActiveRate() {
  try {
    const [rates] = await db.query('SELECT * FROM rates WHERE is_active = 1 ORDER BY effective_start DESC LIMIT 1');
    return rates.length > 0 ? rates[0] : { id: 1, rate_per_kwh: 11.95, is_provisional: 1, source: 'Meralco' };
  } catch (err) {
    return { id: 1, rate_per_kwh: 11.95, is_provisional: 1, source: 'Meralco' };
  }
}

app.get('/api/rates/current', async (req, res) => {
  const rate = await getActiveRate();
  res.json(rate);
});

// Read-only rate history for end users (rate details panel)
app.get('/api/rates/history', authenticate, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT id, rate_per_kwh, rate_basis, source, effective_start, effective_end, is_active, is_provisional, retrieved_at
       FROM rates ORDER BY effective_start DESC, id DESC LIMIT 12`
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Unable to load rate history.' });
  }
});

app.post('/api/usage', authenticate, async (req, res) => {
  try {
    const { applianceId, usageDate, hours } = req.body;
    const hoursNum = parseFloat(hours);

    if (isNaN(hoursNum) || hoursNum < 0.01 || hoursNum > 24) {
      return res.status(400).json({ error: 'Hours must be more than 0 (for example 0.1) and at most 24.0' });
    }

    if (typeof usageDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(usageDate)
        || getManilaDateStr(new Date(usageDate + 'T12:00:00+08:00')) !== usageDate) {
      return res.status(400).json({ error: 'Please choose a valid date.' });
    }
    const todayStr = getManilaDateStr();
    if (usageDate > todayStr) {
      return res.status(400).json({ error: 'Future dates cannot be recorded' });
    }
    const maxHours = maxUsageHoursForDate(usageDate);
    if (hoursNum > maxHours) {
      return res.status(400).json({ error: hoursLimitMessage(maxHours), maxHours });
    }

    const [apps] = await db.query('SELECT wattage, is_archived FROM appliances WHERE id = ? AND user_id = ?', [applianceId, req.user.id]);
    if (apps.length === 0) return res.status(404).json({ error: 'Appliance not found' });
    if (Number(apps[0].is_archived) === 1) {
      return res.status(409).json({ error: 'This appliance is archived. Restore it first to record usage.' });
    }

    const [existing] = await db.query(
      'SELECT id FROM usage_logs WHERE user_id = ? AND appliance_id = ? AND usage_date = ? AND is_voided = 0',
      [req.user.id, applianceId, usageDate]
    );
    if (existing.length > 0) {
      return res.status(409).json({ error: 'A record already exists for this device and date. Please use Correction instead.' });
    }

    const wattage = parseFloat(apps[0].wattage);
    const rate = await getActiveRate();
    const rateVal = parseFloat(rate.rate_per_kwh);
    const kwh = (wattage * hoursNum) / 1000;
    const cost = kwh * rateVal;

    // Check if table contains rate_applied column to populate it
    const [cols] = await db.query(`SHOW COLUMNS FROM usage_logs LIKE 'rate_applied'`);
    if (cols.length > 0) {
      await db.query(
        `INSERT INTO usage_logs (user_id, appliance_id, usage_date, wattage_at_time, hours_used, estimated_kwh, rate_id, rate_per_kwh, rate_applied, estimated_cost)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [req.user.id, applianceId, usageDate, wattage, hoursNum, kwh, rate.id || 1, rateVal, rateVal, cost]
      );
    } else {
      await db.query(
        `INSERT INTO usage_logs (user_id, appliance_id, usage_date, wattage_at_time, hours_used, estimated_kwh, rate_id, rate_per_kwh, estimated_cost)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [req.user.id, applianceId, usageDate, wattage, hoursNum, kwh, rate.id || 1, rateVal, cost]
      );
    }

    await auditUser(req.user, 'Record daily usage', 'Usage', Number(applianceId), `Usage date ${usageDate}`);
    const newAchievements = await awardAchievementsAfterLog(req.user.id);
    res.status(201).json({ kwh, cost, newAchievements, message: 'Usage saved successfully!' });
  } catch (err) {
    console.error('Usage log insert error:', err);
    res.status(500).json({ error: 'Database error: ' + err.message });
  }
});

// Auto-log / Copy Yesterday
app.post('/api/usage/copy-yesterday', authenticate, async (req, res) => {
  const today = getManilaDateStr();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = getManilaDateStr(yesterday);

  try {
    const [yesterdayLogs] = await db.query(
      'SELECT appliance_id, wattage_at_time, hours_used FROM usage_logs WHERE user_id = ? AND usage_date = ? AND is_voided = 0',
      [req.user.id, yesterdayStr]
    );

    if (yesterdayLogs.length === 0) {
      return res.status(404).json({ error: `No active records found from yesterday (${yesterdayStr}) to copy.` });
    }

    const rate = await getActiveRate();
    const rateVal = parseFloat(rate.rate_per_kwh);
    let copiedCount = 0;
    let skippedForTime = 0;
    const maxHoursToday = maxUsageHoursForDate(today);

    const [cols] = await db.query(`SHOW COLUMNS FROM usage_logs LIKE 'rate_applied'`);
    const hasRateApplied = cols.length > 0;

    for (const log of yesterdayLogs) {
      const [exists] = await db.query(
        'SELECT id FROM usage_logs WHERE user_id = ? AND appliance_id = ? AND usage_date = ? AND is_voided = 0',
        [req.user.id, log.appliance_id, today]
      );

      if (exists.length === 0 && parseFloat(log.hours_used) > maxHoursToday) {
        // Yesterday's hours are more than the time that has passed today
        skippedForTime++;
        continue;
      }
      if (exists.length === 0) {
        const kwh = (parseFloat(log.wattage_at_time) * parseFloat(log.hours_used)) / 1000;
        const cost = kwh * rateVal;

        if (hasRateApplied) {
          await db.query(
            `INSERT INTO usage_logs (user_id, appliance_id, usage_date, wattage_at_time, hours_used, estimated_kwh, rate_id, rate_per_kwh, rate_applied, estimated_cost, correction_reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [req.user.id, log.appliance_id, today, log.wattage_at_time, log.hours_used, kwh, rate.id || 1, rateVal, rateVal, cost, `Copied from ${yesterdayStr}`]
          );
        } else {
          await db.query(
            `INSERT INTO usage_logs (user_id, appliance_id, usage_date, wattage_at_time, hours_used, estimated_kwh, rate_id, rate_per_kwh, estimated_cost, correction_reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [req.user.id, log.appliance_id, today, log.wattage_at_time, log.hours_used, kwh, rate.id || 1, rateVal, cost, `Copied from ${yesterdayStr}`]
          );
        }
        copiedCount++;
      }
    }

    if (copiedCount > 0) {
      await auditUser(req.user, "Apply yesterday's usage", 'Usage', null, `${copiedCount} record(s) copied from ${yesterdayStr} to ${today}`);
    }
    const newAchievements = copiedCount > 0 ? await awardAchievementsAfterLog(req.user.id) : [];
    let message = `Copied ${copiedCount} record(s) from yesterday into today.`;
    if (skippedForTime > 0) {
      message += ` ${skippedForTime} record(s) were skipped because they have more hours than have passed today (${maxHoursToday.toFixed(2)} h). Log those later today.`;
    }
    if (copiedCount === 0 && skippedForTime > 0) {
      return res.status(400).json({ error: message });
    }
    res.json({ newAchievements, message });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/usage', authenticate, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT u.id, DATE_FORMAT(u.usage_date, '%Y-%m-%d') AS usage_date, u.hours_used, u.estimated_kwh, u.estimated_cost, u.is_voided, u.void_reason, u.correction_reason, COALESCE(a.name, 'Archived Appliance') AS appliance_name
       FROM usage_logs u
       LEFT JOIN appliances a ON u.appliance_id = a.id
       WHERE u.user_id = ?
       ORDER BY u.usage_date DESC, u.id DESC`,
      [req.user.id]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/usage/:id/correct', authenticate, async (req, res) => {
  const { newHours, reason } = req.body;
  if (!reason || !reason.trim()) return res.status(400).json({ error: 'Correction reason is required' });

  const hoursNum = parseFloat(newHours);
  if (isNaN(hoursNum) || hoursNum < 0.01 || hoursNum > 24) return res.status(400).json({ error: 'Hours must be more than 0 (for example 0.1) and at most 24' });

  try {
    const [logs] = await db.query("SELECT *, DATE_FORMAT(usage_date, '%Y-%m-%d') AS usage_day FROM usage_logs WHERE id = ? AND user_id = ?", [req.params.id, req.user.id]);
    if (logs.length === 0) return res.status(404).json({ error: 'Record not found' });

    const oldLog = logs[0];
    if (oldLog.is_voided) return res.status(409).json({ error: 'This record has already been voided or corrected.' });
    const maxHours = maxUsageHoursForDate(oldLog.usage_day);
    if (hoursNum > maxHours) {
      return res.status(400).json({ error: hoursLimitMessage(maxHours), maxHours });
    }
    if (Math.round(hoursNum * 100) === Math.round(parseFloat(oldLog.hours_used) * 100)) {
      return res.status(400).json({ error: 'No changes in usage hours. Update the hours to correct this record.' });
    }
    const rate = await getActiveRate();
    const rateVal = parseFloat(rate.rate_per_kwh);
    const kwh = (parseFloat(oldLog.wattage_at_time) * hoursNum) / 1000;
    const cost = kwh * rateVal;

    await db.query('UPDATE usage_logs SET is_voided = 1, void_reason = ? WHERE id = ?', [`Corrected: ${reason}`, oldLog.id]);

    const [cols] = await db.query(`SHOW COLUMNS FROM usage_logs LIKE 'rate_applied'`);
    if (cols.length > 0) {
      await db.query(
        `INSERT INTO usage_logs (user_id, appliance_id, usage_date, wattage_at_time, hours_used, estimated_kwh, rate_id, rate_per_kwh, rate_applied, estimated_cost, corrected_from_id, correction_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [req.user.id, oldLog.appliance_id, oldLog.usage_date, oldLog.wattage_at_time, hoursNum, kwh, rate.id || 1, rateVal, rateVal, cost, oldLog.id, reason]
      );
    } else {
      await db.query(
        `INSERT INTO usage_logs (user_id, appliance_id, usage_date, wattage_at_time, hours_used, estimated_kwh, rate_id, rate_per_kwh, estimated_cost, corrected_from_id, correction_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [req.user.id, oldLog.appliance_id, oldLog.usage_date, oldLog.wattage_at_time, hoursNum, kwh, rate.id || 1, rateVal, cost, oldLog.id, reason]
      );
    }

    await auditUser(req.user, 'Correct usage record', 'Usage', oldLog.id, reason.trim());
    const newAchievements = await awardAchievementsAfterLog(req.user.id);
    res.json({ newAchievements, message: 'Record corrected and audit history preserved' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/usage/:id/void', authenticate, async (req, res) => {
  const { reason } = req.body;
  if (!reason || !reason.trim()) return res.status(400).json({ error: 'Void reason is required' });

  try {
    const [result] = await db.query(
      'UPDATE usage_logs SET is_voided = 1, void_reason = ? WHERE id = ? AND user_id = ? AND is_voided = 0',
      [reason.trim(), req.params.id, req.user.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Record not found or already voided' });
    await auditUser(req.user, 'Void usage record', 'Usage', Number(req.params.id), reason.trim());
    res.json({ message: 'Record voided successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- ENERGY SAVINGS TIPS & DASHBOARD SUMMARY ---

// Tips and alerts are written by admins and stored in energy_tips.
// "Applies to" is an appliance category, 'Alert' (daily limit reached) or 'General' (shown when nothing else matches).
const TIP_APPLIES_TO = ['Cooling', 'Kitchen', 'Entertainment', 'Lighting', 'Laundry', 'Alert', 'General'];

function tipTriggerRule(appliesTo) {
  if (appliesTo === 'Alert') return 'Recorded usage reaches or exceeds the user’s daily limit.';
  if (appliesTo === 'General') return 'No other tip matches the user’s active appliances or daily usage.';
  return `User has an active appliance in the ${appliesTo} category.`;
}

function serializeTip(row) {
  return {
    id: row.id,
    category: row.applies_to,
    appliesTo: row.applies_to,
    title: row.title,
    text: row.tip_text,
    triggerRule: tipTriggerRule(row.applies_to),
    active: Boolean(row.is_active)
  };
}

function validateTipBody(body) {
  const appliesTo = String(body.appliesTo || '').trim();
  const title = String(body.title || '').trim().replace(/\s+/g, ' ');
  const text = String(body.text || '').trim().replace(/\s+/g, ' ');
  if (!TIP_APPLIES_TO.includes(appliesTo)) return { error: 'Choose what the tip applies to.' };
  if (title.length < 3 || title.length > 120) return { error: 'Title must be 3–120 characters.' };
  if (text.length < 10 || text.length > 500) return { error: 'Tip text must be 10–500 characters.' };
  return { appliesTo, title, text };
}

app.get('/api/admin/recommendations', isAdmin, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT id, applies_to, title, tip_text, is_active FROM energy_tips ORDER BY id');
    res.json({ items: rows.map(serializeTip) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/recommendations', isAdmin, async (req, res) => {
  const tip = validateTipBody(req.body);
  if (tip.error) return res.status(400).json({ error: tip.error });
  try {
    const [result] = await db.query(
      'INSERT INTO energy_tips (applies_to, label, title, tip_text, created_by) VALUES (?, ?, ?, ?, ?)',
      [tip.appliesTo, tip.appliesTo, tip.title, tip.text, req.user.id]
    );
    await auditUser(req.user, 'Create tip', 'Recommendation', result.insertId, tip.title);
    res.status(201).json({ id: result.insertId, message: 'Tip created.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/admin/recommendations/:id', isAdmin, async (req, res) => {
  const tip = validateTipBody(req.body);
  if (tip.error) return res.status(400).json({ error: tip.error });
  try {
    const [rows] = await db.query('SELECT id, applies_to, label, title, tip_text FROM energy_tips WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Tip not found.' });
    const current = rows[0];
    if (current.applies_to === tip.appliesTo && current.title === tip.title && current.tip_text === tip.text) {
      return res.status(400).json({ error: 'Nothing changed. Edit the tip before saving.' });
    }
    // Keep a custom badge label (e.g. "Standby Power") unless it was just the category name
    const label = current.label && current.label !== current.applies_to ? current.label : tip.appliesTo;
    await db.query(
      'UPDATE energy_tips SET applies_to = ?, label = ?, title = ?, tip_text = ? WHERE id = ?',
      [tip.appliesTo, label, tip.title, tip.text, current.id]
    );
    await auditUser(req.user, 'Edit tip', 'Recommendation', current.id, tip.title);
    res.json({ message: 'Tip updated.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/admin/recommendations/:id/status', isAdmin, async (req, res) => {
  if (typeof req.body.active !== 'boolean') return res.status(400).json({ error: 'Status must be active or inactive.' });
  try {
    const [rows] = await db.query('SELECT id, title, is_active FROM energy_tips WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Tip not found.' });
    if (Boolean(rows[0].is_active) === req.body.active) {
      return res.status(400).json({ error: `Tip is already ${req.body.active ? 'active' : 'inactive'}.` });
    }
    await db.query('UPDATE energy_tips SET is_active = ? WHERE id = ?', [req.body.active ? 1 : 0, rows[0].id]);
    await auditUser(req.user, req.body.active ? 'Activate tip' : 'Deactivate tip', 'Recommendation', rows[0].id, rows[0].title);
    res.json({ message: req.body.active ? 'Tip activated.' : 'Tip deactivated.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Tips a user sees on their own dashboard, taken from the admin-managed list.
async function getTipsForUser(appliances, monthKwh, dailyLimitKwh, todayKwh) {
  let rows;
  try {
    [rows] = await db.query(
      `SELECT applies_to, label, title, tip_text FROM energy_tips
       WHERE is_active = 1 ORDER BY (applies_to = 'Alert') DESC, id ASC`
    );
  } catch (err) {
    return generateEnergyTips(appliances, monthKwh, dailyLimitKwh, todayKwh);
  }
  const categories = new Set(appliances.map((appliance) => appliance.category));
  const fill = (text) => text
    .replace(/\{todayKwh\}/g, todayKwh.toFixed(1))
    .replace(/\{dailyLimitKwh\}/g, dailyLimitKwh.toFixed(1));
  const asTip = (row) => ({ category: row.label || row.applies_to, title: row.title, text: fill(row.tip_text) });

  const tips = rows
    .filter((row) => row.applies_to === 'Alert'
      ? todayKwh >= dailyLimitKwh
      : row.applies_to !== 'General' && categories.has(row.applies_to))
    .map(asTip);
  if (tips.length === 0) rows.filter((row) => row.applies_to === 'General').forEach((row) => tips.push(asTip(row)));
  return tips;
}

// ---- User achievements: progress for the logged-in user ----
// Earned badges are saved to user_achievements the first time they are met, so they stay even if the data changes later.
// Periodic badges (monthly goal, reduction) are judged on the last complete calendar month and awarded once.
async function buildUserAchievements(userId) {
  await ensureAchievementColumns();
  const [[user]] = await db.query('SELECT daily_limit_kwh, monthly_goal_kwh FROM users WHERE id = ?', [userId]);
  const dailyLimit = parseFloat(user.daily_limit_kwh) || 10;
  const goal = parseFloat(user.monthly_goal_kwh) || 200;

  const [dayRows] = await db.query(
    `SELECT DATE_FORMAT(usage_date, '%Y-%m-%d') AS d, SUM(estimated_kwh) AS kwh
     FROM usage_logs WHERE user_id = ? AND is_voided = 0
     GROUP BY usage_date ORDER BY usage_date`,
    [userId]
  );
  const [[countRow]] = await db.query('SELECT COUNT(*) AS n FROM usage_logs WHERE user_id = ? AND is_voided = 0', [userId]);
  const totalRecords = Number(countRow.n) || 0;

  // Longest run of consecutive days with a log
  let longest = 0, run = 0, prev = null;
  dayRows.forEach(r => {
    const cur = new Date(r.d + 'T00:00:00Z');
    run = prev && cur - prev === 86400000 ? run + 1 : 1;
    if (run > longest) longest = run;
    prev = cur;
  });
  const underLimitDays = dayRows.filter(r => Number(r.kwh) <= dailyLimit).length;

  // Last complete calendar month and the month before it
  const [ty, tm] = getManilaDateStr().split('-').map(Number);
  const lastY = tm === 1 ? ty - 1 : ty, lastM = tm === 1 ? 12 : tm - 1;
  const prevY = lastM === 1 ? lastY - 1 : lastY, prevM = lastM === 1 ? 12 : lastM - 1;
  const keyOf = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
  const lastKey = keyOf(lastY, lastM), prevKey = keyOf(prevY, prevM);
  const monthTotals = {};
  dayRows.forEach(r => {
    const k = r.d.substring(0, 7);
    monthTotals[k] = (monthTotals[k] || 0) + Number(r.kwh);
  });
  const hasLast = monthTotals[lastKey] !== undefined;
  const lastKwh = monthTotals[lastKey] || 0;
  const prevKwh = monthTotals[prevKey] || 0;
  const goalPct = goal > 0 ? (lastKwh / goal) * 100 : 0;
  const reductionPct = prevKwh > 0 ? ((prevKwh - lastKwh) / prevKwh) * 100 : 0;

  const [rows] = await db.query(
    `SELECT a.id, a.title, a.description, a.icon, a.criteria_type, a.target_value, a.measurement_period, a.version,
            ua.awarded_at
     FROM achievements a
     LEFT JOIN user_achievements ua ON ua.achievement_id = a.id AND ua.user_id = ?
     WHERE a.is_active = 1
     ORDER BY a.id`,
    [userId]
  );

  const items = [];
  const newlyAwarded = [];
  for (const a of rows) {
    // MONTHLY_GOAL is stored as a fraction of the goal (1.00 = 100%), like the admin page shows it
    const target = a.criteria_type === 'MONTHLY_GOAL' ? Math.round(Number(a.target_value) * 100) : Number(a.target_value);
    const periodic = a.criteria_type === 'MONTHLY_GOAL' || a.criteria_type === 'ENERGY_REDUCTION';
    let value = 0, met = false, label = '', supported = true, bar = 0;

    {
      switch (a.criteria_type) {
        case 'STREAK_DAYS':
          value = longest; met = value >= target;
          label = `${value} / ${target} days in a row`;
          bar = Math.min(100, (value / target) * 100);
          break;
        case 'LOG_COUNT':
          value = totalRecords; met = value >= target;
          label = `${value} / ${target} records`;
          bar = Math.min(100, (value / target) * 100);
          break;
        case 'UNDER_DAILY_LIMIT':
          value = underLimitDays; met = value >= target;
          label = `${value} / ${target} days under the daily limit`;
          bar = Math.min(100, (value / target) * 100);
          break;
        case 'MONTHLY_GOAL':
          value = goalPct; met = hasLast && goalPct <= target;
          label = hasLast ? `${value.toFixed(1)}% of goal last month (max ${target}%)` : 'No complete month logged yet';
          bar = met ? 100 : 0;
          break;
        case 'ENERGY_REDUCTION':
          value = reductionPct; met = hasLast && prevKwh > 0 && reductionPct >= target;
          label = hasLast && prevKwh > 0
            ? `${value.toFixed(1)}% lower than the month before (goal ${target}%)`
            : 'Needs two complete months of logs';
          bar = met ? 100 : Math.max(0, Math.min(100, (value / target) * 100));
          break;
        default:
          supported = false;
          label = 'This rule is not available yet';
      }
    }

    // Save a new badge the first time it is met
    if (supported && met && !a.awarded_at) {
      const [award] = await db.query(
        'INSERT IGNORE INTO user_achievements (user_id, achievement_id, achievement_version, measurement_period) VALUES (?, ?, ?, ?)',
        [userId, a.id, Number(a.version) || 1, periodic ? lastKey : null]
      );
      a.awarded_at = new Date();
      if (award.affectedRows > 0) {
        newlyAwarded.push({ id: a.id, title: a.title });
        // Record the award in the audit trail (the badge itself is the affected record)
        try {
          await writeAuditLog({
            actorId: userId,
            actorRole: 'end_user',
            action: 'Earn achievement',
            module: 'Achievement',
            recordId: a.id,
            reason: `Earned "${a.title}"${periodic && lastKey ? ` for ${lastKey}` : ''}`.slice(0, 255)
          });
        } catch (auditErr) {
          console.error('Achievement audit log failed:', auditErr.message);
        }
      }
    }

    items.push({
      id: a.id,
      title: a.title,
      description: a.description,
      icon: a.icon || '🏆',
      earned: Boolean(a.awarded_at),
      awardedAt: a.awarded_at || null,
      supported,
      label,
      progress: Math.round(Math.max(0, Math.min(100, bar)))
    });
  }

  return {
    items,
    newlyAwarded,
    earnedCount: items.filter(i => i.earned).length,
    total: items.length
  };
}

// Checks the user's achievements right after they log usage, so badges are saved to the database straight away
// instead of waiting for them to open the Achievements tab. A failure here never blocks the usage save.
async function awardAchievementsAfterLog(userId) {
  try {
    const result = await buildUserAchievements(userId);
    return result.newlyAwarded;
  } catch (err) {
    console.error('Achievement award check failed:', err);
    return [];
  }
}

app.get('/api/user/achievements', authenticate, async (req, res) => {
  try {
    res.json(await buildUserAchievements(req.user.id));
  } catch (err) {
    console.error('User achievements error:', err);
    res.status(500).json({ error: 'Could not load achievements.' });
  }
});

app.get('/api/dashboard/summary', authenticate, async (req, res) => {
  try {
    const todayStr = getManilaDateStr();
    const currentMonthStr = todayStr.substring(0, 7);
    const currentYearStr = todayStr.substring(0, 4);

    let powerDraw = 0;
    try {
      const [drawRows] = await db.query('SELECT COALESCE(SUM(wattage), 0) AS total_wattage FROM appliances WHERE user_id = ? AND is_archived = 0', [req.user.id]);
      powerDraw = parseFloat(drawRows[0].total_wattage);
    } catch (e) {}

    let todayKwh = 0, todayCost = 0;
    try {
      const [todayRows] = await db.query(
        `SELECT COALESCE(SUM(estimated_kwh), 0) AS kwh, COALESCE(SUM(estimated_cost), 0) AS cost
         FROM usage_logs WHERE user_id = ? AND usage_date = ? AND is_voided = 0`,
        [req.user.id, todayStr]
      );
      todayKwh = parseFloat(todayRows[0].kwh);
      todayCost = parseFloat(todayRows[0].cost);
    } catch (e) {}

    let monthKwh = 0, monthCost = 0;
    try {
      const [monthRows] = await db.query(
        `SELECT COALESCE(SUM(estimated_kwh), 0) AS kwh, COALESCE(SUM(estimated_cost), 0) AS cost
         FROM usage_logs WHERE user_id = ? AND usage_date LIKE ? AND is_voided = 0`,
        [req.user.id, `${currentMonthStr}%`]
      );
      monthKwh = parseFloat(monthRows[0].kwh);
      monthCost = parseFloat(monthRows[0].cost);
    } catch (e) {}

    let yearlyKwh = 0, yearlyCost = 0, totalYearHours = 0;
    try {
      const [yearRows] = await db.query(
        `SELECT COALESCE(SUM(estimated_kwh), 0) AS kwh, COALESCE(SUM(estimated_cost), 0) AS cost, COALESCE(SUM(hours_used), 0) as total_hours
         FROM usage_logs WHERE user_id = ? AND usage_date LIKE ? AND is_voided = 0`,
        [req.user.id, `${currentYearStr}%`]
      );
      yearlyKwh = parseFloat(yearRows[0].kwh);
      yearlyCost = parseFloat(yearRows[0].cost);
      totalYearHours = parseFloat(yearRows[0].total_hours);
    } catch (e) {}

    const carbon = await getCarbonFactorRecord();
    const carbonFootprint = monthKwh * carbon.factor;

    let breakdown = [];
    try {
      const [bRows] = await db.query(
        `SELECT a.name, a.category, a.wattage, SUM(u.estimated_kwh) as kwh, SUM(u.estimated_cost) as cost
         FROM usage_logs u
         JOIN appliances a ON u.appliance_id = a.id
         WHERE u.user_id = ? AND u.usage_date LIKE ? AND u.is_voided = 0
         GROUP BY a.id, a.name, a.category, a.wattage
         ORDER BY kwh DESC LIMIT 5`,
        [req.user.id, `${currentMonthStr}%`]
      );
      breakdown = bRows;
    } catch (e) {}

    const rate = await getActiveRate();
    const ratePerKwh = parseFloat(rate.rate_per_kwh);
    const goalKwh = parseFloat(req.user.monthly_goal_kwh || 200);
    const goalCost = goalKwh * ratePerKwh;

    // Forecast: weighted average of this month's logged days and the user's usual daily use.
    let forecast = { status: 'insufficient', loggedDays: 0, minDays: 3 };
    try {
      const [dailyRows] = await db.query(
        `SELECT DATE_FORMAT(usage_date, '%Y-%m-%d') AS d, SUM(estimated_kwh) AS kwh
         FROM usage_logs WHERE user_id = ? AND usage_date LIKE ? AND is_voided = 0
         GROUP BY usage_date ORDER BY usage_date`,
        [req.user.id, `${currentMonthStr}%`]
      );

      // Usual daily use: average of logged days in the three months before this one.
      const [yy, mm] = [Number(todayStr.slice(0, 4)), Number(todayStr.slice(5, 7))];
      const windowStart = new Date(Date.UTC(yy, mm - 1 - 3, 1)).toISOString().slice(0, 10);
      const [baseRows] = await db.query(
        `SELECT AVG(day_kwh) AS avg_kwh FROM (
           SELECT SUM(estimated_kwh) AS day_kwh FROM usage_logs
           WHERE user_id = ? AND usage_date >= ? AND usage_date < ? AND is_voided = 0
           GROUP BY usage_date
         ) t`,
        [req.user.id, windowStart, `${currentMonthStr}-01`]
      );
      const baselineDailyKwh = baseRows[0] && baseRows[0].avg_kwh !== null ? parseFloat(baseRows[0].avg_kwh) : null;

      forecast = computeForecast({
        today: todayStr,
        dailyKwh: dailyRows.map((r) => ({ date: r.d, kwh: parseFloat(r.kwh) })),
        baselineDailyKwh,
        ratePerKwh,
        goalKwh
      });
      forecast.rateProvisional = Boolean(rate.is_provisional);
    } catch (e) {
      console.error('Forecast error:', e.message);
      forecast = { status: 'error', loggedDays: 0, minDays: 3 };
    }

    // The month-end projection now comes from the forecast; null until there is enough data.
    const projectedKwh = forecast.status === 'ok' ? forecast.forecastKwh : null;
    const savedVsGoal = projectedKwh === null ? 0 : Math.max(0, goalCost - (projectedKwh * ratePerKwh));

    const [allApps] = await db.query('SELECT category FROM appliances WHERE user_id = ? AND is_archived = 0', [req.user.id]);
    const tips = await getTipsForUser(allApps, monthKwh, parseFloat(req.user.daily_limit_kwh || 10), todayKwh);

    res.json({
      powerDraw,
      todayKwh,
      todayCost,
      monthKwh,
      monthCost,
      yearlyKwh,
      yearlyCost,
      totalYearHours,
      carbonFootprint,
      carbonFactor: carbon.factor,
      dailyLimitKwh: parseFloat(req.user.daily_limit_kwh || 10),
      monthlyGoalKwh: goalKwh,
      projectedKwh,
      forecast,
      savedVsGoal,
      breakdown,
      tips
    });
  } catch (err) {
    console.error('Summary calculation error:', err);
    res.status(500).json({ error: 'Summary error: ' + err.message });
  }
});

// Start listening only after required tables and columns are ready.
(async () => {
  try {
    await repairDatabaseSchema();
    app.listen(PORT, () => {
      console.log(`⚡ SmartWattch Server running at http://localhost:${PORT}`);
      const refreshAndReport = async (triggerType) => {
        const result = await refreshMeralcoRate(triggerType);
        if (!result.success) console.warn('Using the last stored Meralco rate until the API is available.');
      };
      refreshAndReport('startup').catch((err) => console.error('Meralco startup refresh error:', err.message));
      setInterval(() => {
        refreshAndReport('scheduled').catch((err) => console.error('Meralco scheduled refresh error:', err.message));
      }, 24 * 60 * 60 * 1000);
    });
  } catch (err) {
    console.error('SmartWattch could not start (database setup failed):', err.message);
    process.exitCode = 1;
  }
})();