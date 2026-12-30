// Registration, email verification, sign-in, recovery and sign-out.
const http = require('../lib/http');
const session = require('../lib/session');
const tenants = require('../lib/tenants');
const mail = require('../lib/mail');

exports.handler = async event => {
  if (!http.enabled()) return http.json(404, { error: 'not_found' });
  if (event.httpMethod === 'GET') {
    if ((event.queryStringParameters || {}).config) {
      const clientId = String(process.env.GOOGLE_OAUTH_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '').trim();
      return http.json(200, { google_enabled: !!clientId, google_client_id: clientId, posthog_key: String(process.env.POSTHOG_KEY || '').trim() || null });
    }
    const current = await session.getSession(event);
    const tenant = current && await tenants.get(current.tenant_id);
    return http.json(200, { signed_in: !!tenant, email: tenant ? tenant.account_email : null });
  }
  if (event.httpMethod !== 'POST') return http.json(405, { error: 'method' });
  const body = http.parsePost(event);
  if (!body) return http.json(400, { error: 'bad_request' });

  if (body.action === 'request_link') {
    if (!mail.enabled()) return http.json(503, { error: 'email_unavailable' });
    const issued = await session.createLoginToken(body.email, http.clientIp(event), Date.now(), body.prefill, body.attribution);
    if (issued) {
      // The token sits in the URL fragment so it never reaches server logs, and is only
      // consumed by a POST so email link scanners cannot use it up.
      const result = await mail.send({
        to: issued.email,
        subject: `Your Trade Toolsmith sign-in code: ${issued.otp}`,
        text: `Your 6-digit verification code is: ${issued.otp}\n\nEnter this code on the sign-up page, or open the one-time link below (expires in 15 minutes):\n\n${http.siteUrl()}/signup.html#token=${issued.token}\n\nIf you did not ask for this, you can ignore it.`
      });
      if (result && result.ok === false) console.error('sign-in email failed');
    }
    // Same reply either way, so addresses cannot be probed.
    return http.json(200, { ok: true });
  }

  if (body.action === 'verify_otp') {
    const signedIn = await session.redeemLoginOtp(body.email, body.code, http.clientIp(event));
    if (!signedIn) {
      console.warn('sign-in otp rejected', http.clientIp(event));
      return http.json(401, { error: 'code_invalid_or_expired' });
    }
    return http.json(200, { ok: true }, { 'Set-Cookie': session.sessionCookie(signedIn.session) });
  }

  if (body.action === 'verify') {
    const signedIn = await session.redeemLoginToken(body.token);
    if (!signedIn) {
      console.warn('sign-in link rejected', http.clientIp(event));
      return http.json(401, { error: 'link_invalid_or_expired' });
    }
    return http.json(200, { ok: true }, { 'Set-Cookie': session.sessionCookie(signedIn.session) });
  }

  if (body.action === 'google') {
    const clientId = String(process.env.GOOGLE_OAUTH_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '').trim();
    if (!clientId) return http.json(503, { error: 'google_unavailable' });
    if (!await session.rateLimit('google-ip', http.clientIp(event), 20, 15 * 60e3)) {
      return http.json(429, { error: 'slow_down' });
    }
    const idToken = typeof body.credential === 'string' ? body.credential.trim() : '';
    if (!idToken || idToken.length > 4096) return http.json(400, { error: 'google_token_invalid' });
    try {
      const verifyUrl = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`;
      const res = await http.fetchWithTimeout(verifyUrl, { method: 'GET' }, 5000);
      if (!res.ok) return http.json(401, { error: 'google_token_invalid' });
      const info = await res.json();
      const issuerOk = info && (info.iss === 'https://accounts.google.com' || info.iss === 'accounts.google.com');
      const audOk = info && info.aud === clientId;
      const verifiedOk = info && (info.email_verified === true || info.email_verified === 'true');
      const expOk = info && Number(info.exp) * 1000 > Date.now();
      const email = info ? session.normalizeEmail(info.email) : null;
      if (!issuerOk || !audOk || !verifiedOk || !expOk || !email) {
        return http.json(401, { error: 'google_token_invalid' });
      }
      const signedIn = await session.issueSessionForEmail(email, Date.now(), null, body.attribution);
      return http.json(200, { ok: true }, { 'Set-Cookie': session.sessionCookie(signedIn.session) });
    } catch (error) {
      console.error('google sign-in failed', error && error.message);
      return http.json(502, { error: 'google_unavailable' });
    }
  }

  if (body.action === 'logout') {
    await session.destroySession(event);
    return http.json(200, { ok: true }, { 'Set-Cookie': session.sessionCookie('', 0) });
  }
  return http.json(400, { error: 'unknown_action' });
};
