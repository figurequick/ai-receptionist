// Central phone DISPLAY formatting: (318) 555-0142 everywhere a human reads
// a number (SMS alerts, email, board, account, setup, help, site).
// Storage, tel:/sms: hrefs, Twilio/Retell payloads and forwarding dial codes
// stay E.164 / raw digits — only display text goes through here.
function formatPhone(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  const ext = raw.match(/(?:x|ext\.?|extension)\s*(\d{1,6})$/i);
  const digits = raw.replace(/\D/g, '');
  let national = null;
  if (digits.length === 10) national = digits;
  else if (digits.length === 11 && digits[0] === '1') national = digits.slice(1);
  else if (ext && digits.length > 10) {
    const core = digits.slice(0, digits.length - ext[1].length);
    if (core.length === 10) national = core;
    else if (core.length === 11 && core[0] === '1') national = core.slice(1);
  }
  if (!national) return raw; // international / short / unknown: show as given
  const pretty = `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`;
  return ext && digits.length > 10 ? `${pretty} x${ext[1]}` : pretty;
}

// Format E.164 / bare US numbers embedded in a display string (subjects,
// summaries). Leaves URLs and dial codes alone: only +1xxxxxxxxxx and
// standalone 10-digit runs with separators are touched.
function formatPhonesInText(text) {
  return String(text == null ? '' : text)
    .replace(/\+1(\d{3})(\d{3})(\d{4})\b/g, '($1) $2-$3')
    .replace(/(?<![\d*#+])\(?(\d{3})\)?[-. ](\d{3})[-. ](\d{4})(?!\d)/g, '($1) $2-$3');
}

module.exports = { formatPhone, formatPhonesInText };
