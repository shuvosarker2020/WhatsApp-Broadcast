const { cleanText } = require('./security');

/**
 * Normalize a phone number or WhatsApp JID into pure E.164 digits (without '+').
 * Optionally prepends `defaultCountryCode` when the input starts with '0'.
 * Returns { phoneNumber, jid } or null if the input is not a valid 7-15 digit number.
 */
function normalizePhoneNumber(rawInput, defaultCountryCode = '') {
  if (rawInput === null || rawInput === undefined) return null;
  let value = String(rawInput).trim();
  if (!value) return null;

  if (value.includes('@')) {
    value = value.split('@')[0];
  }
  if (value.includes(':')) {
    value = value.split(':')[0];
  }

  let digits = value.replace(/\D/g, '');
  if (!digits) return null;

  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }

  const cleanCc = String(defaultCountryCode || '').replace(/\D/g, '');
  if (cleanCc && digits.startsWith('0') && !digits.startsWith(cleanCc)) {
    digits = cleanCc + digits.slice(1);
  }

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
 * Check if a token looks like a phone number (7-15 digits without multi-letter words).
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
 * Parse a single line into { contactName, phoneNumber, jid }.
 */
function parseContactLine(rawLine, defaultCountryCode = '') {
  const line = String(rawLine || '').trim();
  if (!line) return null;

  // Skip obvious CSV headers
  if (/^(name|contact|contact[_\s]*name|phone|number)\s*[,;\t|]/i.test(line)) {
    return null;
  }

  let contactName = '';
  let rawPhone = '';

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
    } else {
      contactName = parts[0];
      rawPhone = parts[1];
    }
  } else {
    rawPhone = line;
  }

  const normalized = normalizePhoneNumber(rawPhone, defaultCountryCode);
  if (!normalized) {
    return null;
  }

  return {
    contactName: cleanText(contactName) || `+${normalized.phoneNumber}`,
    phoneNumber: normalized.phoneNumber,
    jid: normalized.jid
  };
}

/**
 * Parse raw textarea / CSV / array input containing single or multiple WhatsApp numbers/contacts.
 * Supports:
 * - Single phone number: "+8801711223344"
 * - Comma/semicolon separated numbers on one line: "+8801711000001, +8801711000002"
 * - Multiple lines with optional names: "Alice, +8801711000003" or "+8801711000003, Alice"
 * Returns { recipients, invalidEntries }.
 */
function parseDirectRecipientInput(rawInput, defaultCountryCode = '') {
  if (!rawInput) return { recipients: [], invalidEntries: [] };

  const lines = Array.isArray(rawInput)
    ? rawInput.map(v => String(v || '').trim()).filter(Boolean)
    : String(rawInput).split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  const recipients = [];
  const invalidEntries = [];
  const seenPhones = new Set();

  for (const line of lines) {
    // Skip CSV header rows
    if (/^(name|contact|contact[_\s]*name|phone|number)\s*([,;\t|].*)?$/i.test(line)) {
      continue;
    }

    // If the line splits by comma/semicolon into multiple phone tokens (e.g. "+88017..., +88018..."), parse each one
    if (/[,;]/.test(line)) {
      const parts = line.split(/[,;]+/).map(p => p.trim()).filter(Boolean);
      const allPartsLookLikeNumbers = parts.length > 1 && parts.every(p => looksLikePhoneToken(p));
      if (allPartsLookLikeNumbers) {
        for (const token of parts) {
          const norm = normalizePhoneNumber(token, defaultCountryCode);
          if (norm) {
            if (!seenPhones.has(norm.phoneNumber)) {
              seenPhones.add(norm.phoneNumber);
              recipients.push({
                id: null,
                recipientType: 'individual',
                name: `+${norm.phoneNumber}`,
                jid: norm.jid,
                phone: norm.phoneNumber
              });
            }
          } else {
            invalidEntries.push(token);
          }
        }
        continue;
      }
    }

    const parsed = parseContactLine(line, defaultCountryCode);
    if (parsed) {
      if (!seenPhones.has(parsed.phoneNumber)) {
        seenPhones.add(parsed.phoneNumber);
        recipients.push({
          id: null,
          recipientType: 'individual',
          name: parsed.contactName,
          jid: parsed.jid,
          phone: parsed.phoneNumber
        });
      }
    } else {
      invalidEntries.push(line);
    }
  }

  return { recipients, invalidEntries };
}

module.exports = {
  normalizePhoneNumber,
  parseContactLine,
  parseDirectRecipientInput
};
