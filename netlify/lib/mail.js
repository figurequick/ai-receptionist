// Shared email helper. Every send is skipped unless RESEND_API_KEY and LEAD_FROM are set in Netlify env vars.
const enabled = () => !!(process.env.RESEND_API_KEY && process.env.LEAD_FROM);
const { fetchWithTimeout } = require('./http');

const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Branded HTML shell for every email; plain text always sent alongside for
// clients that block HTML. URLs and phone numbers become tappable.
function brandedHtml({ subject, text, html }) {
  if (html) return html;
  const linkify = (line) => esc(line)
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#0b5cad;font-weight:600">$1</a>')
    .replace(/(^|\s)(tradetoolsmith\.com\/[^\s<]+)/g, '$1<a href="https://$2" style="color:#0b5cad;font-weight:600">$2</a>');
  const paras = String(text || '').split(/\n{2,}/).map(block =>
    `<p style="margin:0 0 14px;line-height:1.55">${block.split('\n').map(linkify).join('<br>')}</p>`).join('');
  return `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#17202a">
<div style="max-width:600px;margin:0 auto;padding:24px 16px">
<div style="background:#0e2a47;color:#fff;border-radius:14px 14px 0 0;padding:18px 24px">
<div style="font-size:13px;letter-spacing:.14em;text-transform:uppercase;opacity:.75">Trade Toolsmith</div>
<div style="font-size:20px;font-weight:700;margin-top:4px">${esc(subject || 'Alert')}</div></div>
<div style="background:#fff;border:1px solid #e3e7ec;border-top:0;border-radius:0 0 14px 14px;padding:24px;font-size:15px">${paras}
<p style="margin:18px 0 0;color:#68707a;font-size:12px">Sent by your Trade Toolsmith receptionist. Reply to this email for help.</p>
</div></div></body></html>`;
}

async function send({ to, subject, text, html, replyTo }) {
  if (!enabled() || !to) return { skipped: true };
  const footer = process.env.BUSINESS_ADDRESS ? `\n\n--\nTrade Toolsmith, ${process.env.BUSINESS_ADDRESS}` : '';
  const r = await fetchWithTimeout('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.LEAD_FROM, to: [to], subject, text: (text || '') + footer, html: brandedHtml({ subject, text: (text || '') + footer, html }), reply_to: replyTo || process.env.OWNER_EMAIL || undefined })
  }, 8000);
  if (!r.ok) console.error('email failed', r.status, await r.text());
  return { ok: r.ok };
}

const first = (n) => String(n || '').trim().split(/\s+/)[0].slice(0, 40) || 'there';
module.exports = { enabled, send, first, brandedHtml, esc };
