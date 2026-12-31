const express = require('express');
const router = express.Router();
const fs = require('fs');
const db = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { cleanText, logAuditEvent } = require('../utils/security');
const { normalizePhoneNumber, parseContactLine } = require('../utils/phone');

/**
 * Match existing individual contacts by normalized phone_number within THIS user's contacts
 * and insert new contacts inside a single transaction.
 */
function upsertContactLines(userId, lines, defaultCategory, defaultCountryCode = '') {
  const findByPhone = db.prepare(`
    SELECT id, contact_name, phone_number, contact_jid, category
    FROM individual_contacts
    WHERE user_id = ? AND phone_number = ?
    LIMIT 1
  `);
  const updateExisting = db.prepare(`
    UPDATE individual_contacts
    SET contact_name = CASE
          WHEN contact_name LIKE '+%' AND ? NOT LIKE '+%' THEN ?
          ELSE contact_name
        END,
        contact_jid = COALESCE(contact_jid, ?),
        is_active = 1,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND user_id = ?
  `);
  const insertStmt = db.prepare(`
    INSERT INTO individual_contacts (user_id, contact_name, phone_number, contact_jid, category)
    VALUES (?, ?, ?, ?, ?)
  `);

  let addedCount = 0;
  let matchedCount = 0;
  let skippedInvalidCount = 0;
  const contactIds = [];
  const seenIds = new Set();

  const tx = db.transaction((rawLines) => {
    for (const rawLine of rawLines) {
      const parsed = parseContactLine(rawLine, defaultCategory, defaultCountryCode);
      if (!parsed) {
        if (String(rawLine || '').trim()) skippedInvalidCount++;
        continue;
      }

      const existing = findByPhone.get(userId, parsed.phoneNumber);
      if (existing) {
        updateExisting.run(parsed.contactName, parsed.contactName, parsed.jid, existing.id, userId);
        matchedCount++;
        if (!seenIds.has(existing.id)) {
          seenIds.add(existing.id);
          contactIds.push(existing.id);
        }
      } else {
        const r = insertStmt.run(
          userId,
          parsed.contactName,
          parsed.phoneNumber,
          parsed.jid,
          parsed.category
        );
        addedCount++;
        const insertedId = Number(r.lastInsertRowid);
        if (insertedId && !seenIds.has(insertedId)) {
          seenIds.add(insertedId);
          contactIds.push(insertedId);
        }
      }
    }
  });

  tx(lines);
  return { addedCount, matchedCount, skippedInvalidCount, contactIds };
}

// GET /api/contacts: List ONLY this user's own individual contacts
router.get('/', requireAuth, (req, res) => {
  const { search, category, all, limit = 50, offset = 0 } = req.query;
  const userId = req.user.id;

  let query = `
    SELECT id, contact_name, phone_number, contact_jid, category, is_active, created_at
    FROM individual_contacts
    WHERE user_id = ? AND is_active = 1
  `;
  const params = [userId];

  if (search) {
    query += ' AND (contact_name LIKE ? OR phone_number LIKE ?)';
    const like = `%${search.trim()}%`;
    params.push(like, like);
  }

  if (category && category !== 'All') {
    query += ' AND category = ?';
    params.push(category);
  }

  query += ' ORDER BY contact_name ASC, id ASC';

  if (!all) {
    query += ' LIMIT ? OFFSET ?';
    params.push(parseInt(limit, 10), parseInt(offset, 10));
  }

  const contacts = db.prepare(query).all(...params);

  let countQuery = 'SELECT COUNT(*) as total FROM individual_contacts WHERE user_id = ? AND is_active = 1';
  const countParams = [userId];
  if (search) {
    countQuery += ' AND (contact_name LIKE ? OR phone_number LIKE ?)';
    const like = `%${search.trim()}%`;
    countParams.push(like, like);
  }
  if (category && category !== 'All') {
    countQuery += ' AND category = ?';
    countParams.push(category);
  }
  const total = db.prepare(countQuery).get(...countParams).total;

  const categories = db.prepare(`
    SELECT DISTINCT category
    FROM individual_contacts
    WHERE user_id = ? AND is_active = 1 AND category IS NOT NULL
    ORDER BY category ASC
  `).all(userId).map(r => r.category);

  res.json({
    success: true,
    total,
    contacts,
    categories
  });
});

// POST /api/contacts: Add a single individual WhatsApp contact for this user
router.post('/', requireAuth, (req, res) => {
  const { contactName, phoneNumber, countryCode, category } = req.body;

  const normalized = normalizePhoneNumber(phoneNumber, countryCode);
  if (!normalized) {
    return res.status(400).json({
      success: false,
      message: 'Please enter a valid WhatsApp phone number with country code (7-15 digits, e.g. +8801711223344).'
    });
  }

  const cleanName = (contactName && cleanText(contactName)) || `+${normalized.phoneNumber}`;
  const cleanCat = category ? cleanText(category) : 'General';

  try {
    const result = db.prepare(`
      INSERT INTO individual_contacts (user_id, contact_name, phone_number, contact_jid, category)
      VALUES (?, ?, ?, ?, ?)
    `).run(req.user.id, cleanName, normalized.phoneNumber, normalized.jid, cleanCat);

    res.json({
      success: true,
      message: `Contact "${cleanName}" (+${normalized.phoneNumber}) added successfully.`,
      contactId: Number(result.lastInsertRowid)
    });
  } catch (err) {
    res.status(400).json({
      success: false,
      message: `Phone number +${normalized.phoneNumber} already exists in your contacts.`
    });
  }
});

// POST /api/contacts/quick-paste: Bulk match or add pasted phone numbers / "Name, Phone" lines
router.post('/quick-paste', requireAuth, (req, res) => {
  const { text, category, countryCode } = req.body;

  if (!text || !text.trim()) {
    return res.status(400).json({ success: false, message: 'Please paste at least one phone number or contact.' });
  }

  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length === 0) {
    return res.status(400).json({ success: false, message: 'No valid phone numbers found in input.' });
  }

  try {
    const defaultCategory = category ? cleanText(category) : 'Pasted';
    const { addedCount, matchedCount, skippedInvalidCount, contactIds } = upsertContactLines(
      req.user.id,
      lines,
      defaultCategory,
      countryCode || ''
    );

    if (contactIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid phone numbers (7-15 digits with country code) were found.'
      });
    }

    logAuditEvent(
      req.user.id,
      req.user.username,
      'CONTACTS_PASTED',
      `Matched ${matchedCount} existing, added ${addedCount} new contacts (skipped ${skippedInvalidCount} invalid)`,
      req.ip
    );

    res.json({
      success: true,
      message: `Matched ${matchedCount} existing and added ${addedCount} new contacts (${contactIds.length} selected${skippedInvalidCount ? `, ${skippedInvalidCount} invalid skipped` : ''}).`,
      addedCount,
      matchedCount,
      skippedInvalidCount,
      contactIds
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to process pasted contacts: ' + err.message });
  }
});

// POST /api/contacts/import: Bulk import from .txt or .csv file
router.post('/import', requireAuth, upload.single('contactsFile'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'Please upload a .txt or .csv contacts file.' });
  }

  try {
    const fileContent = fs.readFileSync(req.file.path, 'utf-8');
    const lines = fileContent.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    try { fs.unlinkSync(req.file.path); } catch (_) {}

    if (lines.length === 0) {
      return res.status(400).json({ success: false, message: 'The uploaded contacts file is empty.' });
    }

    const defaultCategory = req.body.category ? cleanText(req.body.category) : 'Imported';
    const countryCode = req.body.countryCode || '';
    const { addedCount, matchedCount, skippedInvalidCount, contactIds } = upsertContactLines(
      req.user.id,
      lines,
      defaultCategory,
      countryCode
    );

    if (contactIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid phone numbers (7-15 digits) were found in the uploaded file.'
      });
    }

    logAuditEvent(
      req.user.id,
      req.user.username,
      'CONTACTS_IMPORTED',
      `Imported ${addedCount} new, matched ${matchedCount} existing contacts from ${req.file.originalname}`,
      req.ip
    );

    res.json({
      success: true,
      message: `Matched ${matchedCount} existing and added ${addedCount} new contacts (${contactIds.length} selected${skippedInvalidCount ? `, ${skippedInvalidCount} invalid skipped` : ''}).`,
      importedCount: addedCount + matchedCount,
      addedCount,
      matchedCount,
      skippedInvalidCount,
      contactIds
    });
  } catch (err) {
    if (req.file && fs.existsSync(req.file.path)) {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
    }
    res.status(500).json({ success: false, message: 'Import failed: ' + err.message });
  }
});

// PUT /api/contacts/:id: Update existing contact owned by this user
router.put('/:id', requireAuth, (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  const { contactName, phoneNumber, countryCode, category } = req.body;

  const normalized = normalizePhoneNumber(phoneNumber, countryCode);
  if (!normalized) {
    return res.status(400).json({
      success: false,
      message: 'Please enter a valid WhatsApp phone number with country code (7-15 digits).'
    });
  }

  const cleanName = (contactName && cleanText(contactName)) || `+${normalized.phoneNumber}`;
  const cleanCat = category ? cleanText(category) : 'General';

  try {
    const result = db.prepare(`
      UPDATE individual_contacts
      SET contact_name = ?, phone_number = ?, contact_jid = ?, category = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND user_id = ?
    `).run(cleanName, normalized.phoneNumber, normalized.jid, cleanCat, targetId, req.user.id);

    if (result.changes === 0) {
      return res.status(404).json({ success: false, message: 'Contact not found in your directory.' });
    }

    res.json({ success: true, message: 'Contact updated successfully.' });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to update contact: ' + err.message });
  }
});

// DELETE /api/contacts/:id: Delete contact owned by this user
router.delete('/:id', requireAuth, (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  const result = db.prepare('DELETE FROM individual_contacts WHERE id = ? AND user_id = ?').run(targetId, req.user.id);
  if (result.changes === 0) {
    return res.status(404).json({ success: false, message: 'Contact not found in your directory.' });
  }
  res.json({ success: true, message: 'Contact removed.' });
});

module.exports = router;
