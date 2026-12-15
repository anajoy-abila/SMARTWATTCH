const mysql = require('mysql2/promise');
require('dotenv').config();

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD ?? '',   // empty password by default (XAMPP-style root)
  database: process.env.DB_NAME || 'smartwattch_db',
  port: parseInt(process.env.DB_PORT || '3306'),
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  timezone: '+08:00', // Asia/Manila (BR-44)
  // Return DATE columns as plain 'YYYY-MM-DD' strings. As JS Dates they were sent to the
  // browser as UTC (e.g. 2026-11-01 became 2026-10-31T16:00Z), shifting them back a day.
  dateStrings: ['DATE']
});

// Make every connection use Manila time so stored timestamps match what the admin sees
pool.pool.on('connection', (connection) => {
  connection.query("SET time_zone = '+08:00'");
});

module.exports = pool;