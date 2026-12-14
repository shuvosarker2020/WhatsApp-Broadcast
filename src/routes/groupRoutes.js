const express = require('express');
const router = express.Router();
const db = require('../db/database');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const upload = require('../middleware/upload');
const baileysManager = require('../whatsapp/baileysManager');
const { cleanText, logAuditEvent } = require('../utils/security');
const fs = require('fs');

// GET /api/groups: List groups with search and pagination (or all for selection)
router.get('/', requireAuth, (req, res) => {
  const { search, category, all, limit = 50, offset = 0 } = req.query;

  let query = 'SELECT id, group_name, group_jid, category, is_active, created_at FROM group_contacts WHERE is_active = 1';
  const params = [];

  if (search) {
    query += ' AND group_name LIKE ?';
    params.push(`%${search.trim()}%`);
  }

  if (category && category !== 'All') {
    query += ' AND category = ?';
    params.push(category);
  }

  query += ' ORDER BY group_name ASC';

  if (!all) {
    query += ' LIMIT ? OFFSET ?';
    params.push(parseInt(limit, 10), parseInt(offset, 10));
  }

  const groups = db.prepare(query).all(...params);

  // Total count
  let countQuery = 'SELECT COUNT(*) as total FROM group_contacts WHERE is_active = 1';
  const countParams = [];
  if (search) {
    countQuery += ' AND group_name LIKE ?';
    countParams.push(`%${search.trim()}%`);
  }
  if (category && category !== 'All') {
    countQuery += ' AND category = ?';
    countParams.push(category);
  }
  const total = db.prepare(countQuery).get(...countParams).total;

  // Distinct categories
  const categories = db.prepare('SELECT DISTINCT category FROM group_contacts WHERE category IS NOT NULL ORDER BY category ASC').all().map(r => r.category);

  res.json({
    success: true,
    total,
    groups,
    categories
  });
});

// POST /api/groups: Add a single group
router.post('/', requireAuth, (req, res) => {
  const { groupName, groupJid, category } = req.body;

  if (!groupName || !groupName.trim()) {
    return res.status(400).json({ success: false, message: 'Group name is required.' });
  }

  const cleanName = cleanText(groupName);
  const cleanCat = category ? cleanText(category) : 'General';
  const cleanJid = groupJid ? groupJid.trim() : null;

  try {
    const stmt = db.prepare(`
      INSERT INTO group_contacts (group_name, group_jid, category)
      VALUES (?, ?, ?)
    `);
    const result = stmt.run(cleanName, cleanJid, cleanCat);

    res.json({
      success: true,
      message: 'Group added successfully.',
      groupId: result.lastInsertRowid
    });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to add group. It may already exist.' });
  }
});

/**
 * Match existing groups by JID or case-insensitive name (prioritizing live WhatsApp JIDs)
 * and insert any remaining new group names inside a single transaction.
 */
function upsertGroupLines(lines, defaultCategory) {
  const findByJid = db.prepare('SELECT id, group_jid FROM group_contacts WHERE group_jid = ? LIMIT 1');
  const findByName = db.prepare(`
    SELECT id, group_jid FROM group_contacts
    WHERE group_name = ? COLLATE NOCASE AND is_active = 1
    ORDER BY (group_jid IS NOT NULL) DESC, id ASC
    LIMIT 1
  `);
  const updateExistingById = db.prepare(`
    UPDATE group_contacts
    SET group_jid = COALESCE(?, group_jid), updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);
  const insertStmt = db.prepare(`
    INSERT INTO group_contacts (group_name, group_jid, category)
    VALUES (?, ?, ?)
  `);

  let addedCount = 0;
  let matchedCount = 0;
  const groupIds = [];
  const seenIds = new Set();

  const tx = db.transaction((groupLines) => {
    for (const rawLine of groupLines) {
      let name = rawLine;
      let jid = null;
      let cat = defaultCategory;

      if (rawLine.includes(',')) {
        const parts = rawLine.split(',').map(p => p.trim());
        name = parts[0];
        if (parts[1] && parts[1].endsWith('@g.us')) {
          jid = parts[1];
        }
        if (parts[2]) {
          cat = cleanText(parts[2]);
        }
      }

      const cleanedName = cleanText(name);
      if (!cleanedName) continue;

      let existing = jid ? findByJid.get(jid) : null;
      if (!existing) {
        existing = findByName.get(cleanedName);
      }

      if (existing) {
        if (jid && !existing.group_jid) {
          updateExistingById.run(jid, existing.id);
        }
        matchedCount++;
        if (!seenIds.has(existing.id)) {
          seenIds.add(existing.id);
          groupIds.push(existing.id);
        }
      } else {
        const r = insertStmt.run(cleanedName, jid, cat);
        addedCount++;
        const insertedId = Number(r.lastInsertRowid);
        if (insertedId && !seenIds.has(insertedId)) {
          seenIds.add(insertedId);
          groupIds.push(insertedId);
        }
      }
    }
  });

  tx(lines);
  return { addedCount, matchedCount, groupIds };
}

// POST /api/groups/import: Bulk import from text or CSV file (handles 1000+ groups in milliseconds)
router.post('/import', requireAuth, upload.single('groupsFile'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'Please upload a .txt or .csv groups file.' });
  }

  try {
    const fileContent = fs.readFileSync(req.file.path, 'utf-8');
    const lines = fileContent.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0);

    if (lines.length === 0) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ success: false, message: 'The uploaded file is empty.' });
    }

    const defaultCategory = req.body.category ? cleanText(req.body.category) : 'Imported';
    const { addedCount, matchedCount, groupIds } = upsertGroupLines(lines, defaultCategory);
    fs.unlinkSync(req.file.path);

    logAuditEvent(req.user.id, req.user.username, 'GROUPS_IMPORTED', `Imported ${addedCount} new, matched ${matchedCount} existing from ${req.file.originalname}`, req.ip);

    res.json({
      success: true,
      message: `Matched ${matchedCount} existing and added ${addedCount} new groups (${groupIds.length} total selected).`,
      importedCount: addedCount + matchedCount,
      addedCount,
      matchedCount,
      groupIds
    });
  } catch (err) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({ success: false, message: 'Import failed: ' + err.message });
  }
});

// POST /api/groups/sync: Sync participating groups directly from WhatsApp Web (ADMIN ONLY)
router.post('/sync', requireAdmin, async (req, res) => {
  try {
    const groups = await baileysManager.syncParticipatingGroups();
    logAuditEvent(req.user.id, req.user.username, 'GROUPS_SYNCED', `Synced ${groups.length} live WhatsApp groups`, req.ip);
    res.json({
      success: true,
      message: `Successfully synced ${groups.length} groups from WhatsApp.`,
      count: groups.length
    });
  } catch (err) {
    res.status(400).json({
      success: false,
      message: 'Failed to sync groups: ' + err.message
    });
  }
});

// POST /api/groups/quick-paste: Quick import/match from raw pasted text (multiline)
router.post('/quick-paste', requireAuth, (req, res) => {
  const { text, category } = req.body;

  if (!text || !text.trim()) {
    return res.status(400).json({ success: false, message: 'Please paste at least one group name.' });
  }

  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0);

  if (lines.length === 0) {
    return res.status(400).json({ success: false, message: 'No valid group names found in input.' });
  }

  try {
    const defaultCategory = category ? cleanText(category) : 'Pasted';
    const { addedCount, matchedCount, groupIds } = upsertGroupLines(lines, defaultCategory);
    logAuditEvent(req.user.id, req.user.username, 'GROUPS_PASTED', `Matched ${matchedCount} existing and added ${addedCount} new pasted groups`, req.ip);

    res.json({
      success: true,
      message: `Matched ${matchedCount} existing and added ${addedCount} new groups (${groupIds.length} selected).`,
      addedCount,
      matchedCount,
      groupIds
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to process pasted groups: ' + err.message });
  }
});

// PUT /api/groups/:id: Update existing group (ADMIN ONLY)
router.put('/:id', requireAdmin, (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  const { groupName, groupJid, category } = req.body;

  if (!groupName || !groupName.trim()) {
    return res.status(400).json({ success: false, message: 'Group name is required.' });
  }

  const cleanName = cleanText(groupName);
  const cleanCat = category ? cleanText(category) : 'General';
  const cleanJid = groupJid ? groupJid.trim() : null;

  try {
    db.prepare(`
      UPDATE group_contacts
      SET group_name = ?, group_jid = ?, category = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(cleanName, cleanJid, cleanCat, targetId);

    res.json({ success: true, message: 'Group updated successfully.' });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to update group: ' + err.message });
  }
});

// DELETE /api/groups/:id: Delete group (ADMIN ONLY)
router.delete('/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM group_contacts WHERE id = ?').run(req.params.id);
  res.json({ success: true, message: 'Group removed.' });
});

module.exports = router;
