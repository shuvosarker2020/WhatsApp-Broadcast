const express = require('express');
const router = express.Router();
const db = require('../db/database');
const { requireAuth, requireAdmin } = require('../middleware/auth');

// GET /api/history/jobs: List broadcast jobs
router.get('/jobs', requireAuth, (req, res) => {
  const { status, limit = 20, offset = 0 } = req.query;
  const isAdmin = req.user.role === 'admin';

  let query = `
    SELECT j.id, j.template_id, j.template_title, j.message_type, j.total_groups,
           j.success_count, j.fail_count, j.status, j.started_at, j.completed_at,
           u.display_name as sender_name, u.username as sender_username
    FROM broadcast_jobs j
    JOIN users u ON j.user_id = u.id
    WHERE 1=1
  `;
  const params = [];

  // Normal users only see their own history; admins see all
  if (!isAdmin) {
    query += ' AND j.user_id = ?';
    params.push(req.user.id);
  }

  if (status && status !== 'All') {
    query += ' AND j.status = ?';
    params.push(status);
  }

  query += ' ORDER BY j.id DESC LIMIT ? OFFSET ?';
  params.push(parseInt(limit, 10), parseInt(offset, 10));

  const jobs = db.prepare(query).all(...params);

  // Total count for pagination
  let countQuery = 'SELECT COUNT(*) as total FROM broadcast_jobs j WHERE 1=1';
  const countParams = [];
  if (!isAdmin) {
    countQuery += ' AND j.user_id = ?';
    countParams.push(req.user.id);
  }
  if (status && status !== 'All') {
    countQuery += ' AND j.status = ?';
    countParams.push(status);
  }
  const total = db.prepare(countQuery).get(...countParams).total;

  res.json({ success: true, total, jobs });
});

// GET /api/history/jobs/:id/logs: Itemized group delivery logs for a specific job
router.get('/jobs/:id/logs', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.id, 10);
  const isAdmin = req.user.role === 'admin';

  // Verify ownership if not admin
  const job = db.prepare('SELECT id, user_id, template_title FROM broadcast_jobs WHERE id = ?').get(jobId);
  if (!job) {
    return res.status(404).json({ success: false, message: 'Job not found.' });
  }

  if (!isAdmin && job.user_id !== req.user.id) {
    return res.status(403).json({ success: false, message: 'Permission denied to view this job log.' });
  }

  const logs = db.prepare(`
    SELECT id, group_name, group_jid, status, error_message, sent_at
    FROM broadcast_logs
    WHERE job_id = ?
    ORDER BY id ASC
  `).all(jobId);

  res.json({ success: true, jobTitle: job.template_title, logs });
});

// GET /api/history/audit: System Audit Logs (ADMIN ONLY)
router.get('/audit', requireAdmin, (req, res) => {
  const { limit = 100, offset = 0 } = req.query;

  const logs = db.prepare(`
    SELECT id, user_id, username, action, details, ip_address, created_at
    FROM audit_logs
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `).all(parseInt(limit, 10), parseInt(offset, 10));

  const total = db.prepare('SELECT COUNT(*) as total FROM audit_logs').get().total;

  res.json({ success: true, total, logs });
});

// GET /api/history/export/:jobId: Download CSV report of a broadcast
router.get('/export/:jobId', requireAuth, (req, res) => {
  const jobId = parseInt(req.params.jobId, 10);
  const isAdmin = req.user.role === 'admin';

  const job = db.prepare('SELECT * FROM broadcast_jobs WHERE id = ?').get(jobId);
  if (!job || (!isAdmin && job.user_id !== req.user.id)) {
    return res.status(404).json({ success: false, message: 'Job not found or access denied.' });
  }

  const logs = db.prepare('SELECT group_name, group_jid, status, error_message, sent_at FROM broadcast_logs WHERE job_id = ? ORDER BY id ASC').all(jobId);

  // Build CSV
  let csv = 'Group Name,WhatsApp JID,Delivery Status,Error Details,Timestamp\n';
  for (const log of logs) {
    const safeName = `"${(log.group_name || '').replace(/"/g, '""')}"`;
    const safeJid = `"${(log.group_jid || '').replace(/"/g, '""')}"`;
    const safeStatus = log.status;
    const safeErr = `"${(log.error_message || '').replace(/"/g, '""')}"`;
    const safeTime = log.sent_at;
    csv += `${safeName},${safeJid},${safeStatus},${safeErr},${safeTime}\n`;
  }

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="broadcast-job-${jobId}-report.csv"`);
  res.send(csv);
});

module.exports = router;
