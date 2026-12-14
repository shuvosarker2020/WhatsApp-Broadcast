const EventEmitter = require('events');
const db = require('../db/database');
const baileysManager = require('../whatsapp/baileysManager');
const logger = require('../utils/logger');
const config = require('../config/config');

class BroadcastQueue extends EventEmitter {
  constructor() {
    super();
    this.jobs = new Map(); // jobId -> jobState
    this.activeWorkers = 0;
    this.maxConcurrentJobs = 3; // Number of broadcasts running in parallel
    this.queue = []; // Array of jobIds waiting to run
    this.io = null;
  }

  setSocketIO(io) {
    this.io = io;
  }

  emitSocket(event, data, targetUserId = null) {
    if (!this.io) return;
    if (targetUserId) {
      this.io.to('role:admin').to(`user:${targetUserId}`).emit(event, data);
    } else {
      this.io.emit(event, data);
    }
  }

  // Create a new broadcast job and enqueue it
  async createJob({ userId, templateId, groupList, delayMs }) {
    // 1. Fetch template strictly from DB (User CANNOT rewrite message!)
    const template = db.prepare(`
      SELECT id, title, message_type, content_text, file_path, file_name, file_mime
      FROM templates WHERE id = ?
    `).get(templateId);

    if (!template) {
      throw new Error('Template not found or has been deleted by an administrator.');
    }

    if (!groupList || !Array.isArray(groupList) || groupList.length === 0) {
      throw new Error('Please select at least one WhatsApp group.');
    }

    // 2. Insert into broadcast_jobs
    const insertJob = db.prepare(`
      INSERT INTO broadcast_jobs (
        user_id, template_id, template_title, message_type,
        total_groups, success_count, fail_count, status
      ) VALUES (?, ?, ?, ?, ?, 0, 0, 'queued')
    `);

    const result = insertJob.run(
      userId,
      template.id,
      template.title,
      template.message_type,
      groupList.length
    );

    const jobId = result.lastInsertRowid;

    // 3. Store job state
    const jobState = {
      id: jobId,
      userId,
      template,
      groupList, // Array of { id, group_name, group_jid }
      delayMs: delayMs || config.minBroadcastDelayMs,
      total: groupList.length,
      current: 0,
      successCount: 0,
      failCount: 0,
      status: 'queued',
      isCancelled: false,
      startedAt: null
    };

    this.jobs.set(jobId, jobState);
    this.queue.push(jobId);

    logger.info(`[BroadcastQueue] Job #${jobId} enqueued for user ${userId} with ${groupList.length} groups.`);

    this.emitSocket('broadcast:queued', {
      jobId,
      templateTitle: template.title,
      totalGroups: groupList.length,
      status: 'queued'
    }, userId);

    // Trigger queue processing
    this.processNext();

    return jobState;
  }

  processNext() {
    if (this.activeWorkers >= this.maxConcurrentJobs || this.queue.length === 0) {
      return;
    }

    const jobId = this.queue.shift();
    const job = this.jobs.get(jobId);

    if (!job || job.isCancelled) {
      this.processNext();
      return;
    }

    this.activeWorkers++;
    this.runJob(job).finally(() => {
      this.activeWorkers--;
      this.processNext();
    });
  }

  async runJob(job) {
    job.status = 'running';
    job.startedAt = new Date();

    db.prepare(`UPDATE broadcast_jobs SET status = 'running', started_at = CURRENT_TIMESTAMP WHERE id = ?`).run(job.id);

    this.emitSocket('broadcast:started', {
      jobId: job.id,
      total: job.total,
      templateTitle: job.template.title
    }, job.userId);

    const updateJobProgress = db.prepare(`
      UPDATE broadcast_jobs
      SET success_count = ?, fail_count = ?
      WHERE id = ?
    `);

    const insertLog = db.prepare(`
      INSERT INTO broadcast_logs (job_id, user_id, group_name, group_jid, status, error_message)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (let i = 0; i < job.groupList.length; i++) {
      if (job.isCancelled) {
        job.status = 'cancelled';
        db.prepare(`UPDATE broadcast_jobs SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP WHERE id = ?`).run(job.id);
        this.emitSocket('broadcast:cancelled', { jobId: job.id, message: 'Broadcast cancelled by user' }, job.userId);
        logger.warn(`[BroadcastQueue] Job #${job.id} was cancelled.`);
        return;
      }

      const group = job.groupList[i];
      const groupName = group.group_name || group.name || 'Unknown Group';
      let targetJid = group.group_jid || group.jid;

      job.current = i + 1;

      try {
        // Resolve JID if missing
        if (!targetJid || !targetJid.endsWith('@g.us')) {
          targetJid = await baileysManager.resolveGroupJid(groupName);
        }

        if (!targetJid && !baileysManager.simulationMode) {
          throw new Error(`Could not find group JID for "${groupName}". Make sure the phone is a member of this group.`);
        }

        // Format dynamic placeholders
        const now = new Date();
        const formattedDate = now.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
        const formattedTime = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

        const personalize = (text) => {
          if (!text) return '';
          return text
            .replace(/\{group_name\}/gi, groupName)
            .replace(/\{group\}/gi, groupName)
            .replace(/\{date\}/gi, formattedDate)
            .replace(/\{time\}/gi, formattedTime);
        };

        const personalizedContent = personalize(job.template.content_text);

        // Send based on template type
        if (job.template.message_type === 'image') {
          await baileysManager.sendImageMessage(
            targetJid || 'simulated@g.us',
            job.template.file_path,
            personalizedContent
          );
        } else if (job.template.message_type === 'video') {
          await baileysManager.sendVideoMessage(
            targetJid || 'simulated@g.us',
            job.template.file_path,
            personalizedContent
          );
        } else if (job.template.message_type === 'audio') {
          await baileysManager.sendAudioMessage(
            targetJid || 'simulated@g.us',
            job.template.file_path
          );
        } else if (job.template.message_type === 'document') {
          await baileysManager.sendDocumentMessage(
            targetJid || 'simulated@g.us',
            job.template.file_path,
            job.template.file_name,
            job.template.file_mime,
            personalizedContent
          );
        } else {
          // Default text
          await baileysManager.sendTextMessage(
            targetJid || 'simulated@g.us',
            personalizedContent
          );
        }

        job.successCount++;
        job.lastStatus = 'success';
        job.lastError = null;
        insertLog.run(job.id, job.userId, groupName, targetJid || 'simulated@g.us', 'success', null);
      } catch (sendErr) {
        job.failCount++;
        const errorMsg = sendErr.message || 'Unknown sending failure';
        job.lastStatus = 'failed';
        job.lastError = errorMsg;
        insertLog.run(job.id, job.userId, groupName, targetJid || null, 'failed', errorMsg);
        logger.error(`[BroadcastQueue] Failed sending to group ${groupName}:`, errorMsg);
      }

      // Update counters in database
      updateJobProgress.run(job.successCount, job.failCount, job.id);

      // Emit live progress to frontends
      this.emitSocket('broadcast:progress', {
        jobId: job.id,
        current: job.current,
        total: job.total,
        percentage: Math.round((job.current / job.total) * 100),
        currentGroupName: groupName,
        successCount: job.successCount,
        failCount: job.failCount,
        lastStatus: job.lastStatus,
        lastError: job.lastError
      }, job.userId);

      // Pacing delay between groups with random jitter (prevents WhatsApp ban)
      if (i < job.groupList.length - 1 && !job.isCancelled) {
        const jitter = Math.floor(Math.random() * 1000);
        const delay = (job.delayMs || 2000) + jitter;
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }

    // Finished
    job.status = 'completed';
    db.prepare(`
      UPDATE broadcast_jobs
      SET status = 'completed', completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(job.id);

    logger.info(`[BroadcastQueue] Job #${job.id} completed. Success: ${job.successCount}, Failed: ${job.failCount}`);

    this.emitSocket('broadcast:completed', {
      jobId: job.id,
      total: job.total,
      successCount: job.successCount,
      failCount: job.failCount
    }, job.userId);
  }

  cancelJob(jobId, requestedUserId, isAdmin = false) {
    const job = this.jobs.get(jobId);
    if (!job) {
      // Check database
      const row = db.prepare('SELECT id, user_id, status FROM broadcast_jobs WHERE id = ?').get(jobId);
      if (!row) throw new Error('Job not found');
      if (!isAdmin && row.user_id !== requestedUserId) {
        throw new Error('Permission denied to cancel this job.');
      }
      db.prepare(`UPDATE broadcast_jobs SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP WHERE id = ?`).run(jobId);
      return { success: true, message: 'Job marked cancelled in database.' };
    }

    if (!isAdmin && job.userId !== requestedUserId) {
      throw new Error('Permission denied to cancel this job.');
    }

    job.isCancelled = true;
    job.status = 'cancelled';
    db.prepare(`UPDATE broadcast_jobs SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP WHERE id = ?`).run(jobId);

    return { success: true, message: 'Job cancelled successfully.' };
  }

  getJobStatus(jobId) {
    const memoryJob = this.jobs.get(jobId);
    if (memoryJob) {
      return {
        id: memoryJob.id,
        status: memoryJob.status,
        total: memoryJob.total,
        current: memoryJob.current,
        successCount: memoryJob.successCount,
        failCount: memoryJob.failCount,
        percentage: Math.round((memoryJob.current / memoryJob.total) * 100) || 0
      };
    }

    // Query database
    const row = db.prepare(`
      SELECT id, status, total_groups as total, success_count as successCount, fail_count as failCount,
             started_at, completed_at
      FROM broadcast_jobs WHERE id = ?
    `).get(jobId);

    if (!row) return null;

    const current = (row.successCount || 0) + (row.failCount || 0);
    return {
      ...row,
      current,
      percentage: row.total > 0 ? Math.round((current / row.total) * 100) : 0
    };
  }
}

const instance = new BroadcastQueue();
module.exports = instance;
