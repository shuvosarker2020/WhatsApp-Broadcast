const fs = require('fs');
const path = require('path');
const { ZipArchive } = require('archiver');
const config = require('../config/config');
const db = require('../db/database');
const logger = require('../utils/logger');
const { logAuditEvent } = require('../utils/security');

class BackupManager {
  constructor() {
    if (!fs.existsSync(config.backupDir)) {
      fs.mkdirSync(config.backupDir, { recursive: true });
    }
  }

  // Create a full snapshot backup of SQLite database + uploads directory
  async createBackup(userId = null, username = 'System') {
    return new Promise((resolve, reject) => {
      try {
        // 1. Force WAL checkpoint so all committed transactions are flushed into main db file
        logger.info('[Backup] Checkpointing SQLite WAL...');
        db.pragma('wal_checkpoint(TRUNCATE)');

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupFileName = `backup-${timestamp}.zip`;
        const backupFilePath = path.join(config.backupDir, backupFileName);

        const output = fs.createWriteStream(backupFilePath);
        const archive = new ZipArchive({
          zlib: { level: 9 } // Maximum compression
        });

        output.on('close', () => {
          const stats = fs.statSync(backupFilePath);
          const fileSizeMB = (stats.size / 1024 / 1024).toFixed(2);
          logger.info(`[Backup] Completed: ${backupFileName} (${fileSizeMB} MB)`);
          logAuditEvent(userId, username, 'DATABASE_BACKUP_CREATED', `Created backup archive: ${backupFileName} (${fileSizeMB} MB)`);
          this.pruneOldBackups(30);
          resolve({
            fileName: backupFileName,
            filePath: backupFilePath,
            sizeBytes: stats.size,
            sizeMB: fileSizeMB,
            createdAt: new Date().toISOString()
          });
        });

        archive.on('error', (err) => {
          logger.error('[Backup] Archive error', err);
          reject(err);
        });

        archive.pipe(output);

        // Append SQLite DB file
        if (fs.existsSync(config.dbPath)) {
          archive.file(config.dbPath, { name: 'database/whatsapp_broadcast.db' });
        }

        // Append uploaded documents & images
        if (fs.existsSync(config.uploadDir)) {
          archive.directory(config.uploadDir, 'uploads');
        }

        // Finalize archive
        archive.finalize();
      } catch (err) {
        logger.error('[Backup] Failed to create backup', err);
        reject(err);
      }
    });
  }

  // List existing backup archives
  listBackups() {
    if (!fs.existsSync(config.backupDir)) return [];

    const files = fs.readdirSync(config.backupDir);
    return files
      .filter(f => f.endsWith('.zip'))
      .map(file => {
        const fullPath = path.join(config.backupDir, file);
        const stats = fs.statSync(fullPath);
        return {
          fileName: file,
          sizeBytes: stats.size,
          sizeMB: (stats.size / 1024 / 1024).toFixed(2),
          createdAt: stats.birthtime || stats.mtime
        };
      })
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  }

  // Delete backups older than retention limit (default: keep last 30)
  pruneOldBackups(maxToKeep = 30) {
    try {
      const backups = this.listBackups();
      if (backups.length > maxToKeep) {
        const toDelete = backups.slice(maxToKeep);
        for (const item of toDelete) {
          const p = path.join(config.backupDir, item.fileName);
          if (fs.existsSync(p)) fs.unlinkSync(p);
          logger.info(`[Backup] Pruned old backup: ${item.fileName}`);
        }
      }
    } catch (err) {
      logger.error('[Backup] Error pruning backups', err);
    }
  }

  // Schedule automatic daily backup (every 24 hours)
  startAutoBackupSchedule() {
    this.stopAutoBackupSchedule();
    // Run initial backup 10 seconds after boot
    this.initialBackupTimer = setTimeout(() => {
      this.createBackup(null, 'AutoScheduler').catch(err => {
        logger.error('[Backup] Auto initial backup failed', err);
      });
    }, 10000);

    // Then interval every 24 hours
    this.dailyBackupInterval = setInterval(() => {
      logger.info('[Backup] Running scheduled daily backup...');
      this.createBackup(null, 'AutoScheduler').catch(err => {
        logger.error('[Backup] Scheduled backup failed', err);
      });
    }, 24 * 60 * 60 * 1000);
  }

  stopAutoBackupSchedule() {
    if (this.initialBackupTimer) {
      clearTimeout(this.initialBackupTimer);
      this.initialBackupTimer = null;
    }
    if (this.dailyBackupInterval) {
      clearInterval(this.dailyBackupInterval);
      this.dailyBackupInterval = null;
    }
  }
}

const instance = new BackupManager();
module.exports = instance;
