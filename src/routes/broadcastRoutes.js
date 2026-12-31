const express = require('express');
const router = express.Router();
const fs = require('fs');
const db = require('../db/database');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { broadcastLimiter } = require('../middleware/rateLimiter');
const upload = require('../middleware/upload');
const broadcastQueue = require('../queue/broadcastQueue');
const { cleanText, logAuditEvent, sanitizeFilename } = require('../utils/security');

function parseOptionalNonNegativeInt(val) {
  if (val === undefined || val === null || val === '') return undefined;
  const parsed = parseInt(val, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseIdArray(rawVal) {
  if (!rawVal) return [];
  let list = [];
  if (typeof rawVal === 'string') {
    try {
      list = JSON.parse(rawVal);
    } catch (_) {
      list = rawVal.split(',').map(s => parseInt(s.trim(), 10));
    }
  } else if (Array.isArray(rawVal)) {
    list = rawVal;
  }
  return Array.from(new Set(
    (Array.isArray(list) ? list : [])
      .map(n => parseInt(n, 10))
      .filter(n => Number.isInteger(n) && n > 0)
  ));
}

function resolveUserTargetRecipients(userId, groupIds, contactIds) {
  const targetList = [];

  if (groupIds.length > 0) {
    const placeholders = groupIds.map(() => '?').join(',');
    const groups = db.prepare(`
      SELECT id, group_name, group_jid
      FROM group_contacts
      WHERE user_id = ? AND is_active = 1 AND id IN (${placeholders})
    `).all(userId, ...groupIds);

    for (const g of groups) {
      targetList.push({
        id: g.id,
        recipientType: 'group',
        name: g.group_name,
        jid: g.group_jid,
        phone: null
      });
    }
  }

  if (contactIds.length > 0) {
    const placeholders = contactIds.map(() => '?').join(',');
    const contacts = db.prepare(`
      SELECT id, contact_name, phone_number, contact_jid
      FROM individual_contacts
      WHERE user_id = ? AND is_active = 1 AND id IN (${placeholders})
    `).all(userId, ...contactIds);

    for (const c of contacts) {
      targetList.push({
        id: c.id,
        recipientType: 'individual',
        name: c.contact_name,
        jid: c.contact_jid || `${c.phone_number}@s.whatsapp.net`,
        phone: c.phone_number
      });
    }
  }

  return targetList;
}

// POST /api/broadcast/start: Enqueue a broadcast job
// Strict security: User provides ONLY templateId and owned groupIds / contactIds. No message text accepted!
router.post('/start', requireAuth, broadcastLimiter, async (req, res) => {
  try {
    const { templateId, groupIds: rawGroupIds, contactIds: rawContactIds, delayMs, concurrency } = req.body;

    if (!templateId) {
      return res.status(400).json({ success: false, message: 'Template ID is required.' });
    }

    // Strict per-user isolation: non-admin users may ONLY send templates mapped to them by Admin
    if (req.user.role !== 'admin') {
      const allowed = db.prepare('SELECT 1 FROM template_assignments WHERE template_id = ? AND user_id = ?')
        .get(parseInt(templateId, 10), req.user.id);
      if (!allowed) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You can only dispatch templates assigned to your account.'
        });
      }
    }

    const groupIds = parseIdArray(rawGroupIds);
    const contactIds = parseIdArray(rawContactIds);

    if (groupIds.length === 0 && contactIds.length === 0) {
      return res.status(400).json({ success: false, message: 'Please select at least one WhatsApp group or individual contact.' });
    }

    // Fetch strictly this user's own groups & individual contacts from DB
    const targetList = resolveUserTargetRecipients(req.user.id, groupIds, contactIds);
    if (targetList.length === 0) {
      return res.status(400).json({ success: false, message: 'No valid groups or contacts found for the selected IDs.' });
    }

    // Enqueue job
    const jobState = await broadcastQueue.createJob({
      userId: req.user.id,
      templateId: parseInt(templateId, 10),
      targetList,
      delayMs: parseOptionalNonNegativeInt(delayMs),
      concurrency: parseOptionalNonNegativeInt(concurrency)
    });

    logAuditEvent(
      req.user.id,
      req.user.username,
      'BROADCAST_STARTED',
      `Job #${jobState.id}: Template #${templateId} dispatched to ${targetList.length} recipients (${groupIds.length} groups, ${contactIds.length} individuals)`,
      req.ip
    );

    res.json({
      success: true,
      message: `Broadcast job #${jobState.id} queued successfully for ${targetList.length} recipients.`,
      job: {
        id: jobState.id,
        total: jobState.total,
        status: jobState.status,
        concurrency: jobState.concurrency,
        delayMs: jobState.delayMs,
        templateTitle: jobState.template.title
      }
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// POST /api/broadcast/launch-direct: Admin / Direct broadcast with custom text, images, docs, videos, or audio (ADMIN ONLY)
router.post('/launch-direct', requireAdmin, broadcastLimiter, upload.single('mediaFile'), async (req, res) => {
  try {
    const { title, messageType = 'text', contentText, groupIds: rawGroupIds, contactIds: rawContactIds, delayMs, concurrency } = req.body;

    const groupIds = parseIdArray(rawGroupIds);
    const contactIds = parseIdArray(rawContactIds);

    if (groupIds.length === 0 && contactIds.length === 0) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(400).json({ success: false, message: 'Please select at least one WhatsApp group or individual contact.' });
    }

    if (!['text', 'image', 'document', 'video', 'audio'].includes(messageType)) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(400).json({ success: false, message: 'Invalid message type.' });
    }

    let filePath = null;
    let fileName = null;
    let fileMime = null;
    let fileSize = 0;

    if (['image', 'document', 'video', 'audio'].includes(messageType)) {
      if (req.file) {
        filePath = req.file.path;
        fileName = sanitizeFilename(req.file.originalname);
        fileMime = req.file.mimetype;
        fileSize = req.file.size;
      } else if (req.body.existingTemplateId) {
        const exist = db.prepare('SELECT file_path, file_name, file_mime, file_size FROM templates WHERE id = ?').get(parseInt(req.body.existingTemplateId, 10));
        if (exist && exist.file_path && fs.existsSync(exist.file_path)) {
          filePath = exist.file_path;
          fileName = exist.file_name;
          fileMime = exist.file_mime;
          fileSize = exist.file_size;
        } else {
          return res.status(400).json({ success: false, message: `Please attach a ${messageType} file.` });
        }
      } else {
        return res.status(400).json({ success: false, message: `Please attach a ${messageType} file.` });
      }
    } else {
      if (!contentText || !contentText.trim()) {
        return res.status(400).json({ success: false, message: 'Message text content cannot be empty.' });
      }
    }

    // Validate target recipients owned by this admin BEFORE creating template record
    const targetList = resolveUserTargetRecipients(req.user.id, groupIds, contactIds);
    if (targetList.length === 0) {
      if (req.file && fs.existsSync(req.file.path)) {
        try { fs.unlinkSync(req.file.path); } catch (_) {}
      }
      return res.status(400).json({ success: false, message: 'No valid groups or contacts found for the selected IDs.' });
    }

    const cleanTitle = title ? cleanText(title) : `Quick Broadcast - ${new Date().toLocaleDateString()}`;
    const cleanContent = contentText ? cleanText(contentText) : '';

    // Create ad-hoc template record for historical traceability
    const insertTpl = db.prepare(`
      INSERT INTO templates (
        title, message_type, content_text, file_path, file_name, file_mime, file_size, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const tplResult = insertTpl.run(
      cleanTitle,
      messageType,
      cleanContent,
      filePath,
      fileName,
      fileMime,
      fileSize,
      req.user.id
    );

    const templateId = tplResult.lastInsertRowid;

    // Enqueue job
    const jobState = await broadcastQueue.createJob({
      userId: req.user.id,
      templateId,
      targetList,
      delayMs: parseOptionalNonNegativeInt(delayMs),
      concurrency: parseOptionalNonNegativeInt(concurrency)
    });

    logAuditEvent(
      req.user.id,
      req.user.username,
      'DIRECT_BROADCAST_STARTED',
      `Job #${jobState.id}: Direct ${messageType} dispatched to ${targetList.length} recipients`,
      req.ip
    );

    res.json({
      success: true,
      message: `Direct broadcast job #${jobState.id} queued successfully for ${targetList.length} recipients.`,
      job: {
        id: jobState.id,
        total: jobState.total,
        status: jobState.status,
        concurrency: jobState.concurrency,
        delayMs: jobState.delayMs,
        templateTitle: jobState.template.title
      }
    });
  } catch (err) {
    if (req.file && fs.existsSync(req.file.path)) {
      try { fs.unlinkSync(req.file.path); } catch (e) {}
    }
    res.status(400).json({ success: false, message: err.message });
  }
});

// GET /api/broadcast/status/:jobId: Get live job status
router.get('/status/:jobId', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId, 10);
  if (req.user.role !== 'admin') {
    const owner = db.prepare('SELECT user_id FROM broadcast_jobs WHERE id = ?').get(jobId);
    if (!owner) {
      return res.status(404).json({ success: false, message: 'Job not found.' });
    }
    if (owner.user_id !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Permission denied to view this job.' });
    }
  }
  const status = broadcastQueue.getJobStatus(jobId);
  if (!status) {
    return res.status(404).json({ success: false, message: 'Job not found.' });
  }
  res.json({ success: true, job: status });
});

// POST /api/broadcast/cancel/:jobId: Cancel a running or queued job
router.post('/cancel/:jobId', requireAuth, (req, res) => {
  try {
    const jobId = parseInt(req.params.jobId, 10);
    const isAdmin = req.user.role === 'admin';
    const result = broadcastQueue.cancelJob(jobId, req.user.id, isAdmin);

    logAuditEvent(req.user.id, req.user.username, 'BROADCAST_CANCELLED', `Cancelled job #${jobId}`, req.ip);

    res.json(result);
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// GET /api/broadcast/active: Return ONLY this user's own active broadcasts (never leak another user's live send)
router.get('/active', requireAuth, (req, res) => {
  const activeJobs = db.prepare(`
    SELECT j.id, j.template_title, j.message_type, j.total_groups, j.success_count, j.fail_count,
           j.status, j.started_at, u.display_name as sender_name
    FROM broadcast_jobs j
    JOIN users u ON j.user_id = u.id
    WHERE j.status IN ('queued', 'running') AND j.user_id = ?
    ORDER BY j.id DESC
  `).all(req.user.id);

  res.json({ success: true, activeJobs });
});

module.exports = router;
