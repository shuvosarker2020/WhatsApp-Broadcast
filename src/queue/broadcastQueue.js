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
    this.maxConcurrentJobs = config.maxConcurrentJobs || 25; // Allow 10+ concurrent users to dispatch simultaneously
    this.queue = []; // Array of jobIds waiting to run
    this.io = null;
  }

  setSocketIO(io) {
    this.io = io;
  }

  emitSocket(event, data, targetUserId = null) {
    if (!this.io) return;
    if (targetUserId) {
      // Strictly send live broadcast progress ONLY to the user who initiated the broadcast
      this.io.to(`user:${targetUserId}`).emit(event, {
        ...data,
        senderUserId: Number(targetUserId)
      });
    } else {
      this.io.emit(event, data);
    }
  }

  // Create a new broadcast job and enqueue it
  async createJob({ userId, templateId, groupList, targetList, delayMs, concurrency }) {
    // 1. Fetch template strictly from DB (User CANNOT rewrite message!)
    const template = db.prepare(`
      SELECT id, title, message_type, content_text, file_path, file_name, file_mime
      FROM templates WHERE id = ?
    `).get(templateId);

    if (!template) {
      throw new Error('Template not found or has been deleted by an administrator.');
    }

    // Normalize either unified `targetList` or legacy `groupList`
    const normalizedTargets = [];
    if (Array.isArray(targetList) && targetList.length > 0) {
      for (const item of targetList) {
        if (!item) continue;
        const recipientType = item.recipientType === 'individual' ? 'individual' : 'group';
        const displayName = item.name || item.contact_name || item.group_name || (item.phone ? `+${item.phone}` : 'Unknown');
        normalizedTargets.push({
          id: item.id || null,
          recipientType,
          name: displayName,
          jid: item.jid || item.contact_jid || item.group_jid || null,
          phone: item.phone || item.phone_number || null
        });
      }
    } else if (Array.isArray(groupList) && groupList.length > 0) {
      for (const g of groupList) {
        normalizedTargets.push({
          id: g.id || null,
          recipientType: 'group',
          name: g.group_name || g.name || 'Unknown Group',
          jid: g.group_jid || g.jid || null,
          phone: null
        });
      }
    }

    if (normalizedTargets.length === 0) {
      throw new Error('Please select at least one WhatsApp group or individual contact.');
    }

    const parsedDelay = typeof delayMs === 'number' ? delayMs : parseInt(delayMs, 10);
    const resolvedDelayMs = Number.isFinite(parsedDelay) && parsedDelay >= 0
      ? parsedDelay
      : config.minBroadcastDelayMs;

    const parsedConc = parseInt(concurrency, 10);
    const resolvedConcurrency = Number.isFinite(parsedConc) && parsedConc >= 1
      ? Math.min(parsedConc, config.maxBroadcastConcurrency)
      : config.defaultBroadcastConcurrency;

    const userSession = baileysManager.getSession(userId);
    const senderPhone = userSession.connectedUser || (userSession.simulationMode ? 'SIMULATION' : null);

    // 2. Insert into broadcast_jobs
    const insertJob = db.prepare(`
      INSERT INTO broadcast_jobs (
        user_id, template_id, template_title, message_type, sender_phone,
        total_groups, success_count, fail_count, status
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 'queued')
    `);

    const result = insertJob.run(
      userId,
      template.id,
      template.title,
      template.message_type,
      senderPhone,
      normalizedTargets.length
    );

    const jobId = result.lastInsertRowid;

    // 3. Store job state
    const jobState = {
      id: jobId,
      userId,
      template,
      groupList: normalizedTargets, // Unified list of { id, recipientType, name, jid, phone }
      delayMs: resolvedDelayMs,
      concurrency: resolvedConcurrency,
      total: normalizedTargets.length,
      current: 0,
      successCount: 0,
      failCount: 0,
      status: 'queued',
      isCancelled: false,
      startedAt: null
    };

    this.jobs.set(jobId, jobState);
    this.queue.push(jobId);

    logger.info(`[BroadcastQueue] Job #${jobId} enqueued for user ${userId} with ${normalizedTargets.length} recipients.`);

    this.emitSocket('broadcast:queued', {
      jobId,
      templateTitle: template.title,
      totalGroups: normalizedTargets.length,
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
      INSERT INTO broadcast_logs (job_id, user_id, group_name, group_jid, recipient_type, status, error_message)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const workerCount = Math.min(Math.max(job.concurrency || 1, 1), job.groupList.length);
    let nextIndex = 0;
    let completedCount = 0;

    logger.info(`[BroadcastQueue] Job #${job.id} running ${job.groupList.length} recipients with concurrency=${workerCount}, delayMs=${job.delayMs}`);

    const runWorker = async () => {
      while (!job.isCancelled) {
        const idx = nextIndex++;
        if (idx >= job.groupList.length) return;

        const target = job.groupList[idx];
        const recipientType = target.recipientType === 'individual' ? 'individual' : 'group';
        const recipientName = target.name || (target.phone ? `+${target.phone}` : 'Unknown Recipient');
        const displayLabel = recipientType === 'individual' && target.phone && !recipientName.includes(target.phone)
          ? `${recipientName} (+${target.phone})`
          : recipientName;
        let targetJid = target.jid || null;
        let itemStatus = 'success';
        let itemError = null;
        const simFallbackJid = recipientType === 'individual'
          ? (target.phone ? `${target.phone}@s.whatsapp.net` : 'simulated@s.whatsapp.net')
          : 'simulated@g.us';

        try {
          if (recipientType === 'individual') {
            targetJid = await baileysManager.resolveContactJid(job.userId, targetJid || target.phone);
            if (!targetJid && !baileysManager.isSimulationMode(job.userId)) {
              throw new Error(`Invalid phone number for "${recipientName}". Include country code.`);
            }
          } else {
            // Resolve Group JID strictly within this user's own WhatsApp groups/session
            if (!targetJid || !targetJid.endsWith('@g.us')) {
              targetJid = await baileysManager.resolveGroupJid(job.userId, targetJid || recipientName);
            }
            if (!targetJid && !baileysManager.isSimulationMode(job.userId)) {
              throw new Error(`Could not find group JID for "${recipientName}". Make sure your WhatsApp number is a member of this group.`);
            }
          }

          // Format dynamic placeholders
          const now = new Date();
          const formattedDate = now.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
          const formattedTime = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

          const personalize = (text) => {
            if (!text) return '';
            return text
              .replace(/\{group_name\}/gi, recipientName)
              .replace(/\{group\}/gi, recipientName)
              .replace(/\{name\}/gi, recipientName)
              .replace(/\{phone\}/gi, target.phone ? `+${target.phone}` : '')
              .replace(/\{date\}/gi, formattedDate)
              .replace(/\{time\}/gi, formattedTime);
          };

          const personalizedContent = personalize(job.template.content_text);
          const resolvedJid = targetJid || simFallbackJid;

          // Send exclusively through this user's own WhatsApp session
          if (job.template.message_type === 'image') {
            await baileysManager.sendImageMessage(
              job.userId,
              resolvedJid,
              job.template.file_path,
              personalizedContent
            );
          } else if (job.template.message_type === 'video') {
            await baileysManager.sendVideoMessage(
              job.userId,
              resolvedJid,
              job.template.file_path,
              personalizedContent
            );
          } else if (job.template.message_type === 'audio') {
            await baileysManager.sendAudioMessage(
              job.userId,
              resolvedJid,
              job.template.file_path
            );
          } else if (job.template.message_type === 'document') {
            await baileysManager.sendDocumentMessage(
              job.userId,
              resolvedJid,
              job.template.file_path,
              job.template.file_name,
              job.template.file_mime,
              personalizedContent
            );
          } else {
            // Default text
            await baileysManager.sendTextMessage(
              job.userId,
              resolvedJid,
              personalizedContent
            );
          }

          job.successCount++;
          insertLog.run(job.id, job.userId, recipientName, resolvedJid, recipientType, 'success', null);
        } catch (sendErr) {
          job.failCount++;
          itemStatus = 'failed';
          itemError = sendErr.message || 'Unknown sending failure';
          insertLog.run(job.id, job.userId, recipientName, targetJid || null, recipientType, 'failed', itemError);
          logger.error(`[BroadcastQueue] Failed sending to ${recipientType} "${recipientName}":`, itemError);
        }

        completedCount++;
        job.current = completedCount;

        // Update counters in database
        updateJobProgress.run(job.successCount, job.failCount, job.id);

        // Emit live progress to frontends
        this.emitSocket('broadcast:progress', {
          jobId: job.id,
          current: job.current,
          total: job.total,
          percentage: Math.round((job.current / job.total) * 100),
          currentGroupName: displayLabel,
          recipientType,
          successCount: job.successCount,
          failCount: job.failCount,
          lastStatus: itemStatus,
          lastError: itemError
        }, job.userId);

        // Only wait when an explicit delayMs > 0 is configured
        if (job.delayMs > 0 && nextIndex < job.groupList.length && !job.isCancelled) {
          const jitter = Math.floor(Math.random() * Math.min(1000, job.delayMs));
          await new Promise(resolve => setTimeout(resolve, job.delayMs + jitter));
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    if (job.isCancelled) {
      job.status = 'cancelled';
      db.prepare(`UPDATE broadcast_jobs SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP WHERE id = ?`).run(job.id);
      this.emitSocket('broadcast:cancelled', { jobId: job.id, message: 'Broadcast cancelled by user' }, job.userId);
      logger.warn(`[BroadcastQueue] Job #${job.id} was cancelled.`);
      return;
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
