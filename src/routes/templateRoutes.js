const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const db = require('../db/database');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { cleanText, logAuditEvent, sanitizeFilename } = require('../utils/security');

// GET /api/templates: List all templates (Available to both Admin and Normal Users)
router.get('/', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT t.id, t.title, t.message_type, t.content_text, t.file_path, t.file_name, t.file_size, t.file_mime,
           t.created_at, t.updated_at, u.display_name as creator_name
    FROM templates t
    LEFT JOIN users u ON t.created_by = u.id
    ORDER BY t.id DESC
  `).all();

  const templates = rows.map(({ file_path, ...rest }) => ({
    ...rest,
    file_url: file_path ? `/uploads/${path.basename(file_path)}` : null
  }));

  res.json({ success: true, templates });
});

// GET /api/templates/:id: Get single template
router.get('/:id', requireAuth, (req, res) => {
  const row = db.prepare(`
    SELECT t.*, u.display_name as creator_name
    FROM templates t
    LEFT JOIN users u ON t.created_by = u.id
    WHERE t.id = ?
  `).get(req.params.id);

  if (!row) {
    return res.status(404).json({ success: false, message: 'Template not found.' });
  }

  const template = {
    ...row,
    file_url: row.file_path ? `/uploads/${path.basename(row.file_path)}` : null
  };

  res.json({ success: true, template });
});

// POST /api/templates: Create new template (ADMIN ONLY)
router.post('/', requireAdmin, upload.single('mediaFile'), (req, res) => {
  try {
    const { title, messageType, contentText } = req.body;

    if (!title || !messageType) {
      // Remove uploaded file if validation fails
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(400).json({ success: false, message: 'Template title and message type are required.' });
    }

    if (!['text', 'image', 'document', 'video', 'audio'].includes(messageType)) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(400).json({ success: false, message: 'Invalid message type. Must be text, image, document, video, or audio.' });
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
          return res.status(400).json({ success: false, message: `A file attachment is required for ${messageType} templates.` });
        }
      } else {
        return res.status(400).json({ success: false, message: `A file attachment is required for ${messageType} templates.` });
      }
    } else {
      // For text-only, contentText is required
      if (!contentText || !contentText.trim()) {
        return res.status(400).json({ success: false, message: 'Text message content cannot be empty.' });
      }
    }

    const cleanTitle = cleanText(title);
    const cleanContent = contentText ? cleanText(contentText) : '';

    const stmt = db.prepare(`
      INSERT INTO templates (
        title, message_type, content_text, file_path, file_name, file_mime, file_size, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      cleanTitle,
      messageType,
      cleanContent,
      filePath,
      fileName,
      fileMime,
      fileSize,
      req.user.id
    );

    logAuditEvent(req.user.id, req.user.username, 'TEMPLATE_CREATED', `Created ${messageType} template "${cleanTitle}"`, req.ip);

    res.json({
      success: true,
      message: 'Template created successfully.',
      templateId: result.lastInsertRowid
    });
  } catch (err) {
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /api/templates/:id: Update existing template (ADMIN ONLY)
router.put('/:id', requireAdmin, upload.single('mediaFile'), (req, res) => {
  try {
    const templateId = parseInt(req.params.id, 10);
    const existing = db.prepare('SELECT * FROM templates WHERE id = ?').get(templateId);

    if (!existing) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(404).json({ success: false, message: 'Template not found.' });
    }

    const { title, messageType, contentText } = req.body;

    const newTitle = title ? cleanText(title) : existing.title;
    const newType = messageType || existing.message_type;
    const newContent = contentText !== undefined ? cleanText(contentText) : existing.content_text;

    let newFilePath = existing.file_path;
    let newFileName = existing.file_name;
    let newFileMime = existing.file_mime;
    let newFileSize = existing.file_size;

    // If a new file is uploaded, replace the old file (unlink old only if unreferenced)
    if (req.file) {
      if (existing.file_path && fs.existsSync(existing.file_path)) {
        const refCount = db.prepare('SELECT COUNT(*) as cnt FROM templates WHERE file_path = ? AND id != ?').get(existing.file_path, templateId).cnt;
        if (refCount === 0) {
          try { fs.unlinkSync(existing.file_path); } catch (e) {}
        }
      }
      newFilePath = req.file.path;
      newFileName = sanitizeFilename(req.file.originalname);
      newFileMime = req.file.mimetype;
      newFileSize = req.file.size;
    }

    db.prepare(`
      UPDATE templates
      SET title = ?, message_type = ?, content_text = ?,
          file_path = ?, file_name = ?, file_mime = ?, file_size = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newTitle, newType, newContent, newFilePath, newFileName, newFileMime, newFileSize, templateId);

    logAuditEvent(req.user.id, req.user.username, 'TEMPLATE_UPDATED', `Updated template "${newTitle}" (#${templateId})`, req.ip);

    res.json({
      success: true,
      message: 'Template updated successfully.'
    });
  } catch (err) {
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    res.status(500).json({ success: false, message: err.message });
  }
});

// DELETE /api/templates/:id: Delete template (ADMIN ONLY)
router.delete('/:id', requireAdmin, (req, res) => {
  const template = db.prepare('SELECT * FROM templates WHERE id = ?').get(req.params.id);
  if (!template) {
    return res.status(404).json({ success: false, message: 'Template not found.' });
  }

  // Delete attached file only if no other template/record references it
  if (template.file_path && fs.existsSync(template.file_path)) {
    const refCount = db.prepare('SELECT COUNT(*) as cnt FROM templates WHERE file_path = ? AND id != ?').get(template.file_path, template.id).cnt;
    if (refCount === 0) {
      try {
        fs.unlinkSync(template.file_path);
      } catch (e) {
        // Continue even if file delete fails
      }
    }
  }

  db.prepare('DELETE FROM templates WHERE id = ?').run(template.id);
  logAuditEvent(req.user.id, req.user.username, 'TEMPLATE_DELETED', `Deleted template "${template.title}" (#${template.id})`, req.ip);

  res.json({ success: true, message: 'Template deleted successfully.' });
});

module.exports = router;
