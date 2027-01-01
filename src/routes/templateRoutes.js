const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const db = require('../db/database');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { cleanText, logAuditEvent, sanitizeFilename } = require('../utils/security');

const templateUpload = upload.fields([
  { name: 'mediaFile', maxCount: 1 },
  { name: 'textFile', maxCount: 1 }
]);

function cleanupUploadedFiles(req) {
  const mediaFile = req.files?.mediaFile?.[0] || req.file;
  const textFile = req.files?.textFile?.[0];
  [mediaFile, textFile].forEach(f => {
    if (f?.path && fs.existsSync(f.path)) {
      try { fs.unlinkSync(f.path); } catch (_) {}
    }
  });
}

function parseAssignedUserIds(raw) {
  if (raw === undefined || raw === null || raw === '') return [];
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) list = parsed;
      } catch (_) {
        list = [];
      }
    } else {
      list = trimmed.split(',');
    }
  }
  const unique = new Set();
  for (const item of list) {
    const id = parseInt(String(item).trim(), 10);
    if (Number.isInteger(id) && id > 0) unique.add(id);
  }
  return Array.from(unique);
}

function syncTemplateAssignments(templateId, userIds) {
  const tx = db.transaction((ids) => {
    db.prepare('DELETE FROM template_assignments WHERE template_id = ?').run(templateId);
    if (!ids || ids.length === 0) return;

    const findUser = db.prepare('SELECT id FROM users WHERE id = ?');
    const insertAssign = db.prepare('INSERT OR IGNORE INTO template_assignments (template_id, user_id) VALUES (?, ?)');
    for (const uid of ids) {
      if (findUser.get(uid)) {
        insertAssign.run(templateId, uid);
      }
    }
  });
  tx(userIds);
}

function getAssignmentsMap(templateIds) {
  const map = new Map();
  if (!templateIds || templateIds.length === 0) return map;
  const placeholders = templateIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT ta.template_id, u.id, u.username, u.display_name, u.role
    FROM template_assignments ta
    JOIN users u ON ta.user_id = u.id
    WHERE ta.template_id IN (${placeholders})
    ORDER BY u.id ASC
  `).all(...templateIds);

  for (const r of rows) {
    if (!map.has(r.template_id)) map.set(r.template_id, []);
    map.get(r.template_id).push({
      id: r.id,
      username: r.username,
      display_name: r.display_name,
      role: r.role
    });
  }
  return map;
}

// GET /api/templates: Admin sees all templates + mappings; Normal users see ONLY templates mapped to them
router.get('/', requireAuth, (req, res) => {
  const isAdmin = req.user.role === 'admin';

  const rows = isAdmin
    ? db.prepare(`
        SELECT t.id, t.title, t.message_type, t.content_text, t.file_path, t.file_name, t.file_size, t.file_mime,
               t.created_at, t.updated_at, u.display_name as creator_name
        FROM templates t
        LEFT JOIN users u ON t.created_by = u.id
        ORDER BY t.id DESC
      `).all()
    : db.prepare(`
        SELECT t.id, t.title, t.message_type, t.content_text, t.file_path, t.file_name, t.file_size, t.file_mime,
               t.created_at, t.updated_at, u.display_name as creator_name
        FROM templates t
        INNER JOIN template_assignments ta ON t.id = ta.template_id AND ta.user_id = ?
        LEFT JOIN users u ON t.created_by = u.id
        ORDER BY t.id DESC
      `).all(req.user.id);

  const assignMap = isAdmin ? getAssignmentsMap(rows.map(r => r.id)) : null;

  const templates = rows.map(({ file_path, ...rest }) => {
    const base = {
      ...rest,
      file_url: file_path ? `/uploads/${path.basename(file_path)}` : null
    };
    if (isAdmin) {
      const assignedUsers = assignMap.get(rest.id) || [];
      base.assigned_users = assignedUsers;
      base.assigned_user_ids = assignedUsers.map(u => u.id);
    }
    return base;
  });

  res.json({ success: true, templates });
});

// GET /api/templates/:id: Single template (strictly checks per-user mapping for non-admins)
router.get('/:id', requireAuth, (req, res) => {
  const templateId = parseInt(req.params.id, 10);
  const isAdmin = req.user.role === 'admin';

  if (!isAdmin) {
    const allowed = db.prepare('SELECT 1 FROM template_assignments WHERE template_id = ? AND user_id = ?').get(templateId, req.user.id);
    if (!allowed) {
      return res.status(403).json({ success: false, message: 'Access denied. This template is not assigned to your account.' });
    }
  }

  const row = db.prepare(`
    SELECT t.*, u.display_name as creator_name
    FROM templates t
    LEFT JOIN users u ON t.created_by = u.id
    WHERE t.id = ?
  `).get(templateId);

  if (!row) {
    return res.status(404).json({ success: false, message: 'Template not found.' });
  }

  const { file_path, ...safeRow } = row;
  const template = {
    ...safeRow,
    file_url: file_path ? `/uploads/${path.basename(file_path)}` : null
  };

  if (isAdmin) {
    const assigned = getAssignmentsMap([templateId]).get(templateId) || [];
    template.assigned_users = assigned;
    template.assigned_user_ids = assigned.map(u => u.id);
  }

  res.json({ success: true, template });
});

// POST /api/templates: Create new template (ADMIN ONLY) - supports text, .txt upload, images, docs, video, audio & user mapping
router.post('/', requireAdmin, templateUpload, (req, res) => {
  try {
    const { title, messageType } = req.body;
    let contentText = req.body.contentText || '';
    const mediaFile = req.files?.mediaFile?.[0] || null;
    const textFile = req.files?.textFile?.[0] || null;

    if (!title || !messageType) {
      cleanupUploadedFiles(req);
      return res.status(400).json({ success: false, message: 'Template title and message type are required.' });
    }

    if (!['text', 'image', 'document', 'video', 'audio'].includes(messageType)) {
      cleanupUploadedFiles(req);
      return res.status(400).json({ success: false, message: 'Invalid message type. Must be text, image, document, video, or audio.' });
    }

    // Read optional .txt file upload cleanly into contentText and discard temp file
    if (textFile) {
      if (!contentText.trim()) {
        contentText = fs.readFileSync(textFile.path, 'utf-8');
      }
      try { fs.unlinkSync(textFile.path); } catch (_) {}
    }

    let filePath = null;
    let fileName = null;
    let fileMime = null;
    let fileSize = 0;

    if (['image', 'document', 'video', 'audio'].includes(messageType)) {
      if (mediaFile) {
        filePath = mediaFile.path;
        fileName = sanitizeFilename(mediaFile.originalname);
        fileMime = mediaFile.mimetype;
        fileSize = mediaFile.size;
      } else if (req.body.existingTemplateId) {
        const exist = db.prepare('SELECT file_path, file_name, file_mime, file_size FROM templates WHERE id = ?').get(parseInt(req.body.existingTemplateId, 10));
        if (exist && exist.file_path && fs.existsSync(exist.file_path)) {
          filePath = exist.file_path;
          fileName = exist.file_name;
          fileMime = exist.file_mime;
          fileSize = exist.file_size;
        } else {
          cleanupUploadedFiles(req);
          return res.status(400).json({ success: false, message: `A file attachment is required for ${messageType} templates.` });
        }
      } else {
        cleanupUploadedFiles(req);
        return res.status(400).json({ success: false, message: `A file attachment is required for ${messageType} templates.` });
      }
    } else {
      // Allow uploading a .txt file in mediaFile slot if messageType === 'text'
      if (mediaFile) {
        if (!contentText.trim() && /\.txt$/i.test(mediaFile.originalname)) {
          contentText = fs.readFileSync(mediaFile.path, 'utf-8');
        }
        try { fs.unlinkSync(mediaFile.path); } catch (_) {}
      }
      if (!contentText || !contentText.trim()) {
        return res.status(400).json({ success: false, message: 'Text message content or .txt file cannot be empty.' });
      }
    }

    const cleanTitle = cleanText(title);
    const cleanContent = contentText ? cleanText(contentText) : '';
    const assignedUserIds = parseAssignedUserIds(req.body.assignedUserIds);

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

    const newTemplateId = Number(result.lastInsertRowid);
    syncTemplateAssignments(newTemplateId, assignedUserIds);

    logAuditEvent(
      req.user.id,
      req.user.username,
      'TEMPLATE_CREATED',
      `Created ${messageType} template "${cleanTitle}" (assigned users: ${assignedUserIds.join(',') || 'none'})`,
      req.ip
    );

    res.json({
      success: true,
      message: 'Template created and mapped successfully.',
      templateId: newTemplateId
    });
  } catch (err) {
    cleanupUploadedFiles(req);
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /api/templates/:id: Update existing template & user mapping (ADMIN ONLY)
router.put('/:id', requireAdmin, templateUpload, (req, res) => {
  try {
    const templateId = parseInt(req.params.id, 10);
    const existing = db.prepare('SELECT * FROM templates WHERE id = ?').get(templateId);

    if (!existing) {
      cleanupUploadedFiles(req);
      return res.status(404).json({ success: false, message: 'Template not found.' });
    }

    const { title, messageType } = req.body;
    let contentText = req.body.contentText;
    const mediaFile = req.files?.mediaFile?.[0] || null;
    const textFile = req.files?.textFile?.[0] || null;

    if (textFile) {
      const uploadedText = fs.readFileSync(textFile.path, 'utf-8');
      if (contentText === undefined || !String(contentText).trim()) {
        contentText = uploadedText;
      }
      try { fs.unlinkSync(textFile.path); } catch (_) {}
    }

    const newTitle = title ? cleanText(title) : existing.title;
    const newType = messageType || existing.message_type;
    const newContent = contentText !== undefined ? cleanText(contentText) : existing.content_text;

    let newFilePath = existing.file_path;
    let newFileName = existing.file_name;
    let newFileMime = existing.file_mime;
    let newFileSize = existing.file_size;

    if (mediaFile) {
      if (newType === 'text') {
        if ((contentText === undefined || !String(contentText).trim()) && /\.txt$/i.test(mediaFile.originalname)) {
          contentText = fs.readFileSync(mediaFile.path, 'utf-8');
        }
        try { fs.unlinkSync(mediaFile.path); } catch (_) {}
      } else {
        if (existing.file_path && fs.existsSync(existing.file_path)) {
          const refCount = db.prepare('SELECT COUNT(*) as cnt FROM templates WHERE file_path = ? AND id != ?').get(existing.file_path, templateId).cnt;
          if (refCount === 0) {
            try { fs.unlinkSync(existing.file_path); } catch (_) {}
          }
        }
        newFilePath = mediaFile.path;
        newFileName = sanitizeFilename(mediaFile.originalname);
        newFileMime = mediaFile.mimetype;
        newFileSize = mediaFile.size;
      }
    }

    db.prepare(`
      UPDATE templates
      SET title = ?, message_type = ?, content_text = ?,
          file_path = ?, file_name = ?, file_mime = ?, file_size = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newTitle, newType, contentText !== undefined ? cleanText(contentText) : newContent, newFilePath, newFileName, newFileMime, newFileSize, templateId);

    if (req.body.assignedUserIds !== undefined) {
      const assignedUserIds = parseAssignedUserIds(req.body.assignedUserIds);
      syncTemplateAssignments(templateId, assignedUserIds);
    }

    logAuditEvent(req.user.id, req.user.username, 'TEMPLATE_UPDATED', `Updated template "${newTitle}" (#${templateId})`, req.ip);

    res.json({
      success: true,
      message: 'Template updated successfully.'
    });
  } catch (err) {
    cleanupUploadedFiles(req);
    res.status(500).json({ success: false, message: err.message });
  }
});

// DELETE /api/templates/:id: Delete template (ADMIN ONLY) while keeping historical broadcast jobs & logs intact
router.delete('/:id', requireAdmin, (req, res) => {
  const template = db.prepare('SELECT * FROM templates WHERE id = ?').get(req.params.id);
  if (!template) {
    return res.status(404).json({ success: false, message: 'Template not found.' });
  }

  const activeUsingTpl = db.prepare(
    "SELECT COUNT(*) as cnt FROM broadcast_jobs WHERE template_id = ? AND status IN ('queued', 'running')"
  ).get(template.id).cnt;
  if (activeUsingTpl > 0) {
    return res.status(400).json({
      success: false,
      message: 'Cannot delete a template while a broadcast using it is queued or running.'
    });
  }

  if (template.file_path && fs.existsSync(template.file_path)) {
    const refCount = db.prepare('SELECT COUNT(*) as cnt FROM templates WHERE file_path = ? AND id != ?').get(template.file_path, template.id).cnt;
    if (refCount === 0) {
      try {
        fs.unlinkSync(template.file_path);
      } catch (_) {}
    }
  }

  db.prepare('DELETE FROM templates WHERE id = ?').run(template.id);
  logAuditEvent(req.user.id, req.user.username, 'TEMPLATE_DELETED', `Deleted template "${template.title}" (#${template.id})`, req.ip);

  res.json({ success: true, message: 'Template deleted successfully. Broadcast history has been preserved.' });
});

module.exports = router;
