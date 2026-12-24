// Shared email helper. Every send is skipped unless RESEND_API_KEY and LEAD_FROM are set in Netlify env vars.
const enabled = () => !!(process.env.RESEND_API_KEY && process.env.LEAD_FROM);
const { fetchWithTimeout } = require('./http');

async function send({ to, subject, text, html, replyTo }) {
  if (!enabled() || !to) return { skipped: true };
  const footer = process.env.BUSINESS_ADDRESS ? `\n\n--\nTrade Toolsmith, ${process.env.BUSINESS_ADDRESS}` : '';
  const r = await fetchWithTimeout('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.LEAD_FROM, to: [to], subject, text: html ? undefined : (text || '') + footer, html: html || undefined, reply_to: replyTo || process.env.OWNER_EMAIL || undefined })
  }, 8000);
  if (!r.ok) console.error('email failed', r.status, await r.text());
  return { ok: r.ok };
}

const first = (n) => String(n || '').trim().split(/\s+/)[0].slice(0, 40) || 'there';
module.exports = { enabled, send, first };
