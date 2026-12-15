-- SmartWattch MySQL Database Schema (MySQL 8.0.16+)
CREATE DATABASE IF NOT EXISTS smartwattch_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE smartwattch_db;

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
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_users_session_token (session_token),
  INDEX idx_users_role_status (role, status),
  CONSTRAINT chk_users_daily_limit CHECK (daily_limit_kwh > 0),
  CONSTRAINT chk_users_monthly_goal CHECK (monthly_goal_kwh > 0),
  CONSTRAINT chk_users_limit_vs_goal CHECK (daily_limit_kwh <= monthly_goal_kwh),
  CONSTRAINT chk_users_streak CHECK (login_streak >= 0)
);

CREATE TABLE IF NOT EXISTS appliances (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  name VARCHAR(100) NOT NULL,
  category VARCHAR(50) NOT NULL DEFAULT 'General',
  wattage DECIMAL(10, 2) NOT NULL,
  is_archived TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_appliances_user_archived (user_id, is_archived),
  CONSTRAINT chk_wattage CHECK (wattage > 0 AND wattage <= 10000),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS rates (
  id INT AUTO_INCREMENT PRIMARY KEY,
  rate_per_kwh DECIMAL(10, 4) NOT NULL,
  rate_basis VARCHAR(100) NOT NULL DEFAULT 'Overall Residential Reference Rate',
  source VARCHAR(100) NOT NULL DEFAULT 'Meralco',
  effective_start DATE NOT NULL,
  effective_end DATE NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  is_provisional TINYINT(1) NOT NULL DEFAULT 0,
  retrieved_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_rates_active_start (is_active, effective_start),
  INDEX idx_rates_effective_start (effective_start),
  CONSTRAINT chk_rates_positive CHECK (rate_per_kwh > 0),
  CONSTRAINT chk_rates_dates CHECK (effective_end IS NULL OR effective_end >= effective_start)
);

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
  INDEX idx_meralco_attempts_created_at (created_at),
  FOREIGN KEY (triggered_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS usage_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  appliance_id INT NOT NULL,
  usage_date DATE NOT NULL,
  wattage_at_time DECIMAL(10, 2) NOT NULL,
  hours_used DECIMAL(5, 2) NOT NULL,
  estimated_kwh DECIMAL(10, 4) NOT NULL,
  rate_id INT NOT NULL,
  rate_per_kwh DECIMAL(10, 4) NOT NULL,
  estimated_cost DECIMAL(12, 2) NOT NULL,
  is_voided TINYINT(1) NOT NULL DEFAULT 0,
  void_reason VARCHAR(255) NULL,
  corrected_from_id INT NULL,
  correction_reason VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  active_key VARCHAR(40) GENERATED ALWAYS AS (IF(is_voided = 0, CONCAT(appliance_id, '-', usage_date), NULL)) VIRTUAL,
  UNIQUE KEY uq_usage_active_day (active_key),
  INDEX idx_usage_user_date (user_id, usage_date, is_voided),
  INDEX idx_usage_appliance (appliance_id),
  INDEX idx_usage_corrected_from (corrected_from_id),
  CONSTRAINT chk_hours CHECK (hours_used >= 0 AND hours_used <= 24.0),
  CONSTRAINT chk_usage_wattage CHECK (wattage_at_time > 0),
  CONSTRAINT chk_usage_kwh CHECK (estimated_kwh >= 0),
  CONSTRAINT chk_usage_rate CHECK (rate_per_kwh > 0),
  CONSTRAINT chk_usage_cost CHECK (estimated_cost >= 0),
  CONSTRAINT chk_usage_void_reason CHECK (is_voided = 0 OR void_reason IS NOT NULL),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  FOREIGN KEY (appliance_id) REFERENCES appliances(id) ON DELETE RESTRICT,
  FOREIGN KEY (rate_id) REFERENCES rates(id) ON DELETE RESTRICT,
  FOREIGN KEY (corrected_from_id) REFERENCES usage_logs(id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS achievements (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(50) NOT NULL UNIQUE,
  title VARCHAR(100) NOT NULL,
  description VARCHAR(255) NOT NULL,
  icon VARCHAR(255) NOT NULL DEFAULT '🏆', -- emoji, or an uploaded badge image path such as IMG/badges/badge-123.png
  criteria_type VARCHAR(50) NOT NULL,
  target_value DECIMAL(8, 2) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  version INT NOT NULL DEFAULT 1,
  measurement_period VARCHAR(30) NOT NULL DEFAULT 'Not required',
  effective_from DATE NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_ach_target CHECK (target_value > 0),
  CONSTRAINT chk_ach_version CHECK (version >= 1)
);

-- One row per version of an achievement's rules, so earlier criteria stay on record after an admin edits them.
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
  CONSTRAINT chk_ach_ver_target CHECK (target_value > 0),
  CONSTRAINT chk_ach_ver_version CHECK (version >= 1),
  FOREIGN KEY (achievement_id) REFERENCES achievements(id) ON DELETE CASCADE,
  FOREIGN KEY (changed_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS user_achievements (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  achievement_id INT NOT NULL,
  achievement_version INT NOT NULL DEFAULT 1, -- which version of the rules the user met
  awarded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  measurement_period VARCHAR(50) NULL,
  UNIQUE KEY uq_user_badge (user_id, achievement_id),
  INDEX idx_user_ach_achievement (achievement_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (achievement_id) REFERENCES achievements(id) ON DELETE RESTRICT
);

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
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_created_at (created_at),
  INDEX idx_audit_actor (actor_id),
  INDEX idx_audit_module_action (affected_module, action),
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS energy_tips (
  id INT AUTO_INCREMENT PRIMARY KEY,
  applies_to VARCHAR(50) NOT NULL,
  label VARCHAR(50) NULL,
  title VARCHAR(120) NOT NULL,
  tip_text VARCHAR(500) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_tips_active (is_active, applies_to),
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS emission_factors (
  id INT AUTO_INCREMENT PRIMARY KEY,
  factor DECIMAL(8, 4) NOT NULL,
  source VARCHAR(150) NOT NULL,
  coverage VARCHAR(100) NOT NULL DEFAULT 'Philippines',
  period_start DATE NOT NULL,
  updated_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_emission_factor CHECK (factor > 0),
  FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

-- Seed data (safe to re-run)
INSERT INTO rates (rate_per_kwh, rate_basis, source, effective_start, is_active, is_provisional)
SELECT 11.9500, 'Overall Residential Reference Rate', 'Meralco (fallback)', '2026-01-01', 1, 1
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM rates);

INSERT IGNORE INTO achievements (code, title, description, icon, criteria_type, target_value)
VALUES
  ('FIRST_RECORD', 'First Record', 'Save your first valid daily usage record', 'IMG/badges/badge-1795750079765.png', 'LOG_COUNT', 1.00),
  ('CONSISTENT_TRACKER', 'Consistent Tracker', 'Complete usage recording for 7 consecutive days', 'IMG/badges/badge-1795750085075.png', 'STREAK_DAYS', 7.00),
  ('ENERGY_SAVER', 'Energy Saver', 'Recorded daily usage remained under configured daily limit', 'IMG/badges/badge-1795750091083.png', 'UNDER_DAILY_LIMIT', 1.00),
  ('GOAL_ACHIEVER', 'Monthly Goal Achieved', 'Complete the month remaining within the consumption goal', 'IMG/badges/badge-1795750097894.png', 'MONTHLY_GOAL', 1.00);

-- Version 1 snapshot for every achievement that has no history yet (safe to re-run)
INSERT INTO achievement_versions
  (achievement_id, version, title, description, icon, criteria_type, target_value, measurement_period, effective_from)
SELECT a.id, a.version, a.title, a.description, a.icon, a.criteria_type, a.target_value,
       a.measurement_period, COALESCE(a.effective_from, DATE(a.created_at))
FROM achievements a
WHERE NOT EXISTS (
  SELECT 1 FROM achievement_versions v WHERE v.achievement_id = a.id AND v.version = a.version
);

INSERT INTO energy_tips (applies_to, label, title, tip_text)
SELECT * FROM (
  SELECT 'Alert' AS applies_to, 'Alert' AS label, 'Daily Limit Reached' AS title,
         'Today''s recorded usage ({todayKwh} kWh) reached your daily threshold of {dailyLimitKwh} kWh. Unplug idle devices to curb overage.' AS tip_text
  UNION ALL SELECT 'Cooling', 'Cooling', 'Optimal Air Conditioner Setting',
         'Running your AC at 24°C–25°C instead of 20°C reduces compressor workload, lowering daily electricity consumption by up to 25%.'
  UNION ALL SELECT 'Kitchen', 'Kitchen', 'Refrigerator Airflow & Door Seals',
         'Maintain a 3-inch gap behind your refrigerator for coil ventilation. Worn rubber door gaskets cause cold leaks, spiking monthly power draw.'
  UNION ALL SELECT 'Entertainment', 'Standby Power', 'Eliminate Phantom Power Draw',
         'Gaming consoles, PCs, and smart TVs on standby consume 5–15W continuously. Use switchable extension strips to eliminate idle power.'
  UNION ALL SELECT 'Laundry', 'Laundry', 'Full Laundry Loads',
         'Wash full batches using cold water wash cycles to save up to 80% on water heating energy.'
  UNION ALL SELECT 'General', 'General', 'Track Peak Appliance Usage',
         'Heating and cooling appliances drive the majority of household costs. Consistently record daily hours to pinpoint conservation opportunities.'
) AS seed
WHERE NOT EXISTS (SELECT 1 FROM energy_tips);

INSERT INTO emission_factors (factor, source, coverage, period_start)
SELECT 0.7122, 'Configured emission factor', 'Philippines', '2026-01-01'
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM emission_factors);

INSERT IGNORE INTO users (username, password_hash, display_name, role, status)
VALUES ('admin', 'bd7f73f82df38d7393b0f7d9f5416fb203379432172a2f1f31fea93556709329fa2760879602747956141a0847d2e427d38add2b0552011334561b14aa8c893d', 'System Administrator', 'system_admin', 'active');
-- Forgot-password codes (only an HMAC of each 6-digit code is stored)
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
);
