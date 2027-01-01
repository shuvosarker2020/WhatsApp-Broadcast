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

// Enable WAL mode and busy timeout for high concurrency (10+ multi-WhatsApp users)
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');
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

    -- Per-User Template Mapping (Only Admin assigns templates/txt/images to specific users)
    CREATE TABLE IF NOT EXISTS template_assignments (
      template_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (template_id, user_id),
      FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    -- WhatsApp Group Directory (Scoped per user so each user syncs/manages their own WhatsApp groups)
    CREATE TABLE IF NOT EXISTS group_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 1,
      group_name TEXT NOT NULL,
      group_jid TEXT,
      category TEXT DEFAULT 'General',
      is_active INTEGER DEFAULT 1,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(user_id, group_jid)
    );

    -- Synced WhatsApp Individual Contacts (Scoped per user so each user only sees their own synced WhatsApp contacts)
    CREATE TABLE IF NOT EXISTS whatsapp_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 1,
      contact_name TEXT NOT NULL,
      phone_number TEXT DEFAULT '',
      contact_jid TEXT NOT NULL,
      lid TEXT,
      source TEXT DEFAULT 'WhatsApp Live',
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(user_id, contact_jid)
    );

    -- Broadcast Jobs (template_id becomes NULL if template is deleted so historical reports remain intact)
    CREATE TABLE IF NOT EXISTS broadcast_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      template_id INTEGER,
      template_title TEXT NOT NULL,
      message_type TEXT NOT NULL,
      sender_phone TEXT,
      total_groups INTEGER NOT NULL DEFAULT 0,
      success_count INTEGER NOT NULL DEFAULT 0,
      fail_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
      started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      completed_at DATETIME,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE SET NULL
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
    CREATE INDEX IF NOT EXISTS idx_broadcast_logs_job ON broadcast_logs(job_id);
    CREATE INDEX IF NOT EXISTS idx_broadcast_logs_status ON broadcast_logs(status);
    CREATE INDEX IF NOT EXISTS idx_broadcast_jobs_user ON broadcast_jobs(user_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_user ON audit_logs(user_id);
    CREATE INDEX IF NOT EXISTS idx_template_assignments_user ON template_assignments(user_id);
  `);

  // Migrate existing group_contacts table cleanly to include per-user isolation + UNIQUE(user_id, group_jid)
  const groupCols = db.prepare('PRAGMA table_info(group_contacts)').all();
  if (!groupCols.some(c => c.name === 'user_id')) {
    db.pragma('foreign_keys = OFF');
    const migrateGroups = db.transaction(() => {
      db.exec(`
        CREATE TABLE group_contacts_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL DEFAULT 1,
          group_name TEXT NOT NULL,
          group_jid TEXT,
          category TEXT DEFAULT 'General',
          is_active INTEGER DEFAULT 1,
          notes TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          UNIQUE(user_id, group_jid)
        );
        INSERT INTO group_contacts_migrated (id, user_id, group_name, group_jid, category, is_active, notes, created_at, updated_at)
        SELECT id, 1, group_name, group_jid, category, is_active, notes, created_at, updated_at FROM group_contacts;
        DROP TABLE group_contacts;
        ALTER TABLE group_contacts_migrated RENAME TO group_contacts;
      `);
    });
    migrateGroups();
    db.pragma('foreign_keys = ON');
    console.log('[DB] Migrated group_contacts to per-user WhatsApp ownership');
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_group_contacts_name ON group_contacts(group_name);
    CREATE INDEX IF NOT EXISTS idx_group_contacts_category ON group_contacts(category);
    CREATE INDEX IF NOT EXISTS idx_group_contacts_user_name ON group_contacts(user_id, group_name);
    CREATE INDEX IF NOT EXISTS idx_group_contacts_user_cat ON group_contacts(user_id, category);
    CREATE INDEX IF NOT EXISTS idx_wa_contacts_user_name ON whatsapp_contacts(user_id, contact_name);
    CREATE INDEX IF NOT EXISTS idx_wa_contacts_user_phone ON whatsapp_contacts(user_id, phone_number);
    CREATE INDEX IF NOT EXISTS idx_wa_contacts_user_lid ON whatsapp_contacts(user_id, lid);
  `);

  const jobCols = db.prepare('PRAGMA table_info(broadcast_jobs)').all();
  if (!jobCols.some(c => c.name === 'sender_phone')) {
    db.exec('ALTER TABLE broadcast_jobs ADD COLUMN sender_phone TEXT;');
  }

  const logCols = db.prepare('PRAGMA table_info(broadcast_logs)').all();
  if (!logCols.some(c => c.name === 'recipient_type')) {
    db.exec("ALTER TABLE broadcast_logs ADD COLUMN recipient_type TEXT NOT NULL DEFAULT 'group';");
  }

  // Migrate existing broadcast_jobs table cleanly so deleting a template sets template_id = NULL instead of wiping history
  const jobFks = db.prepare('PRAGMA foreign_key_list(broadcast_jobs)').all();
  const templateFk = jobFks.find(fk => fk.from === 'template_id');
  if (templateFk && String(templateFk.on_delete).toUpperCase() !== 'SET NULL') {
    db.pragma('foreign_keys = OFF');
    const migrateJobs = db.transaction(() => {
      db.exec(`
        CREATE TABLE broadcast_jobs_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          template_id INTEGER,
          template_title TEXT NOT NULL,
          message_type TEXT NOT NULL,
          sender_phone TEXT,
          total_groups INTEGER NOT NULL DEFAULT 0,
          success_count INTEGER NOT NULL DEFAULT 0,
          fail_count INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
          started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          completed_at DATETIME,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE SET NULL
        );
        INSERT INTO broadcast_jobs_migrated (
          id, user_id, template_id, template_title, message_type, sender_phone,
          total_groups, success_count, fail_count, status, started_at, completed_at
        )
        SELECT
          id, user_id, template_id, template_title, message_type, sender_phone,
          total_groups, success_count, fail_count, status, started_at, completed_at
        FROM broadcast_jobs;
        DROP TABLE broadcast_jobs;
        ALTER TABLE broadcast_jobs_migrated RENAME TO broadcast_jobs;
        CREATE INDEX IF NOT EXISTS idx_broadcast_jobs_user ON broadcast_jobs(user_id);
      `);
    });
    migrateJobs();
    db.pragma('foreign_keys = ON');
    console.log('[DB] Migrated broadcast_jobs foreign key to preserve broadcast history when templates are deleted');
  }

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

    // Seed sample templates and map them to default dispatcher for initial setup
    const insertTemplate = db.prepare(`
      INSERT INTO templates (title, message_type, content_text, created_by)
      VALUES (?, ?, ?, ?)
    `);
    const assignTpl = db.prepare(`
      INSERT OR IGNORE INTO template_assignments (template_id, user_id)
      VALUES (?, ?)
    `);

    const t1 = insertTemplate.run(
      'Official Weekly Announcement',
      'text',
      '🚨 *Weekly Operational Announcement*\n\nPlease be informed of our schedule updates for the upcoming week. All team leads are requested to review project deadlines and report status by 4:00 PM Friday.\n\nThank you for your cooperation!',
      1
    );
    assignTpl.run(t1.lastInsertRowid, 2);

    const t2 = insertTemplate.run(
      'Urgent Notice: System Maintenance',
      'text',
      '⚠️ *URGENT NOTICE*\n\nScheduled system maintenance will be conducted tonight from 11:00 PM to 2:00 AM UTC. Some services may experience temporary interruptions during this window.\n\nBest regards,\nOperations Team',
      1
    );
    assignTpl.run(t2.lastInsertRowid, 2);

    console.log('[DB] Seeded default templates mapped to dispatcher');

    // Seed sample groups for Admin testing (each user syncs their own live groups)
    const insertGroup = db.prepare(`
      INSERT INTO group_contacts (user_id, group_name, group_jid, category)
      VALUES (?, ?, ?, ?)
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
        insertGroup.run(1, name, jid, cat);
      }
    });

    insertManyGroups(sampleGroups);
    console.log('[DB] Seeded initial sample groups');
  }
}

initializeDatabase();

module.exports = db;
