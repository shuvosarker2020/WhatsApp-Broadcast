const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const config = require('../config/config');

// Ensure database directory exists
const dbDir = path.dirname(config.dbPath);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

// Open SQLite database
const db = new Database(config.dbPath, {
  // verbose: config.nodeEnv === 'development' ? console.log : null
});

// Enable WAL mode for high concurrency (handles 100+ concurrent users without locks)
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');

function initializeDatabase() {
  // Create schema
  db.exec(`
    -- Users Table (RBAC: 'admin' vs 'user')
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'user')),
      display_name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- Templates Table (Admin defined messages: txt, doc, image, video, audio)
    CREATE TABLE IF NOT EXISTS templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      message_type TEXT NOT NULL CHECK(message_type IN ('text', 'image', 'document', 'video', 'audio')),
      content_text TEXT,
      file_path TEXT,
      file_name TEXT,
      file_mime TEXT,
      file_size INTEGER DEFAULT 0,
      created_by INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
    );

    -- WhatsApp Group Directory
    CREATE TABLE IF NOT EXISTS group_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_name TEXT NOT NULL,
      group_jid TEXT UNIQUE,
      category TEXT DEFAULT 'General',
      is_active INTEGER DEFAULT 1,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- Broadcast Jobs
    CREATE TABLE IF NOT EXISTS broadcast_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      template_id INTEGER NOT NULL,
      template_title TEXT NOT NULL,
      message_type TEXT NOT NULL,
      total_groups INTEGER NOT NULL DEFAULT 0,
      success_count INTEGER NOT NULL DEFAULT 0,
      fail_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
      started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      completed_at DATETIME,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE CASCADE
    );

    -- Itemized Broadcast Logs (Historical Information for each group delivery)
    CREATE TABLE IF NOT EXISTS broadcast_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      group_name TEXT NOT NULL,
      group_jid TEXT,
      status TEXT NOT NULL CHECK(status IN ('success', 'failed')),
      error_message TEXT,
      sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (job_id) REFERENCES broadcast_jobs(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    -- Audit Logs (Security, Login Attempts, Template Changes, Backup Events)
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      username TEXT,
      action TEXT NOT NULL,
      details TEXT,
      ip_address TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- Indexes for high-speed queries on large datasets (1000+ groups / thousands of logs)
    CREATE INDEX IF NOT EXISTS idx_group_contacts_name ON group_contacts(group_name);
    CREATE INDEX IF NOT EXISTS idx_group_contacts_category ON group_contacts(category);
    CREATE INDEX IF NOT EXISTS idx_broadcast_logs_job ON broadcast_logs(job_id);
    CREATE INDEX IF NOT EXISTS idx_broadcast_logs_status ON broadcast_logs(status);
    CREATE INDEX IF NOT EXISTS idx_broadcast_jobs_user ON broadcast_jobs(user_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_user ON audit_logs(user_id);
  `);

  // Seed default Admin & Dispatcher if no users exist
  const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get().count;
  if (userCount === 0) {
    const adminPasswordHash = bcrypt.hashSync('Admin@123456', 12);
    const userPasswordHash = bcrypt.hashSync('User@123456', 12);

    const insertUser = db.prepare(`
      INSERT INTO users (username, password_hash, role, display_name)
      VALUES (?, ?, ?, ?)
    `);

    insertUser.run('admin', adminPasswordHash, 'admin', 'System Administrator');
    insertUser.run('dispatcher', userPasswordHash, 'user', 'Field Dispatcher');
    console.log('[DB] Seeded initial users: admin / Admin@123456, dispatcher / User@123456');

    // Seed sample templates
    const insertTemplate = db.prepare(`
      INSERT INTO templates (title, message_type, content_text, created_by)
      VALUES (?, ?, ?, ?)
    `);

    insertTemplate.run(
      'Official Weekly Announcement',
      'text',
      '🚨 *Weekly Operational Announcement*\n\nPlease be informed of our schedule updates for the upcoming week. All team leads are requested to review project deadlines and report status by 4:00 PM Friday.\n\nThank you for your cooperation!',
      1
    );

    insertTemplate.run(
      'Urgent Notice: System Maintenance',
      'text',
      '⚠️ *URGENT NOTICE*\n\nScheduled system maintenance will be conducted tonight from 11:00 PM to 2:00 AM UTC. Some services may experience temporary interruptions during this window.\n\nBest regards,\nOperations Team',
      1
    );

    console.log('[DB] Seeded default templates');

    // Seed sample groups for testing (user can add more or upload 1000s)
    const insertGroup = db.prepare(`
      INSERT INTO group_contacts (group_name, group_jid, category)
      VALUES (?, ?, ?)
    `);

    const sampleGroups = [
      ['Sales Representatives Group A', '120363000000000001@g.us', 'Sales'],
      ['Regional Support Officers', '120363000000000002@g.us', 'Support'],
      ['Marketing Coordinators West', '120363000000000003@g.us', 'Marketing'],
      ['Project Managers Lead Forum', '120363000000000004@g.us', 'Management'],
      ['Logistics & Fleet Drivers', '120363000000000005@g.us', 'Operations'],
      ['VIP Client Relations Circle', '120363000000000006@g.us', 'Client Support'],
      ['Technical Infrastructure Alerts', '120363000000000007@g.us', 'IT'],
      ['Emergency Response Team 1', '120363000000000008@g.us', 'Emergency'],
      ['HR Employee Notice Board', '120363000000000009@g.us', 'HR'],
      ['North Region Store Supervisors', '120363000000000010@g.us', 'Retail']
    ];

    const insertManyGroups = db.transaction((groups) => {
      for (const [name, jid, cat] of groups) {
        insertGroup.run(name, jid, cat);
      }
    });

    insertManyGroups(sampleGroups);
    console.log('[DB] Seeded initial sample groups');
  }
}

initializeDatabase();

module.exports = db;
