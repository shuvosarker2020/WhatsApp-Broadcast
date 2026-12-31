const { cleanText } = require('./security');

/**
 * Normalize a phone number or WhatsApp JID into pure E.164 digits (without '+').
 * Optionally prepends `defaultCountryCode` when the input starts with a single '0'.
 * Returns { phoneNumber, jid } or null if the input is not a valid 7-15 digit number.
 */
function normalizePhoneNumber(rawInput, defaultCountryCode = '') {
  if (rawInput === null || rawInput === undefined) return null;
  let value = String(rawInput).trim();
  if (!value) return null;

  // Strip JID suffix if someone pasted a full WhatsApp JID like 8801711223344@s.whatsapp.net
  if (value.includes('@')) {
    value = value.split('@')[0];
  }
  if (value.includes(':')) {
    value = value.split(':')[0];
  }

  // Keep only digits
  let digits = value.replace(/\D/g, '');
  if (!digits) return null;

  // Convert international double-zero prefix (00...) to plain digits
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }

  const cleanCc = String(defaultCountryCode || '').replace(/\D/g, '');
  if (cleanCc && digits.startsWith('0') && !digits.startsWith(cleanCc)) {
    digits = cleanCc + digits.slice(1);
  }

  // Strip remaining leading zeros (invalid in E.164 country codes)
  digits = digits.replace(/^0+/, '');

  if (digits.length < 7 || digits.length > 15) {
    return null;
  }

  return {
    phoneNumber: digits,
    jid: `${digits}@s.whatsapp.net`
  };
}

/**
 * Check if a token looks like a phone number (primarily digits/separators, 7-15 digits).
 */
function looksLikePhoneToken(token) {
  if (!token) return false;
  const trimmed = String(token).trim();
  if (!trimmed || /[a-zA-Z]{2,}/.test(trimmed.replace(/@s\.whatsapp\.net|@c\.us/gi, ''))) {
    return false;
  }
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

/**
 * Parse a pasted or imported contact line into { contactName, phoneNumber, jid, category }.
 * Supports:
 * - "+8801711223344"
 * - "Alice, +8801711223344"
 * - "Alice, +8801711223344, VIP"
 * - "+8801711223344, Alice, VIP"
 * - "Alice | +8801711223344" / "Alice <+8801711223344>" / tab / semicolon separated
 */
function parseContactLine(rawLine, defaultCategory = 'Imported', defaultCountryCode = '') {
  const line = String(rawLine || '').trim();
  if (!line) return null;

  // Skip obvious CSV headers
  if (/^(name|contact|contact[_\s]*name)\s*[,;\t|]/i.test(line)) {
    return null;
  }

  let contactName = '';
  let rawPhone = '';
  let category = defaultCategory || 'Imported';

  const angleMatch = /^(.+?)\s*<([^>]+)>\s*$/.exec(line);
  if (angleMatch) {
    contactName = angleMatch[1].trim();
    rawPhone = angleMatch[2].trim();
  } else if (/[,;\t|]/.test(line)) {
    const parts = line.split(/[,;\t|]/).map(p => p.trim()).filter(Boolean);
    if (parts.length === 1) {
      rawPhone = parts[0];
    } else if (looksLikePhoneToken(parts[0]) && !looksLikePhoneToken(parts[1])) {
      rawPhone = parts[0];
      contactName = parts[1];
      if (parts[2]) category = parts[2];
    } else {
      contactName = parts[0];
      rawPhone = parts[1];
      if (parts[2]) category = parts[2];
    }
  } else {
    rawPhone = line;
  }

  const normalized = normalizePhoneNumber(rawPhone, defaultCountryCode);
  if (!normalized) {
    return null;
  }

  const cleanedName = cleanText(contactName) || `+${normalized.phoneNumber}`;
  const cleanedCat = cleanText(category) || 'General';

  return {
    contactName: cleanedName,
    phoneNumber: normalized.phoneNumber,
    jid: normalized.jid,
    category: cleanedCat
  };
}

module.exports = {
  normalizePhoneNumber,
  parseContactLine
};
