// Registration, email verification, sign-in, recovery and sign-out.
const http = require('../lib/http');
const session = require('../lib/session');
const tenants = require('../lib/tenants');
const mail = require('../lib/mail');

exports.handler = async event => {
  if (!http.enabled()) return http.json(404, { error: 'not_found' });
  if (event.httpMethod === 'GET') {
    const current = await session.getSession(event);
    const tenant = current && await tenants.get(current.tenant_id);
    return http.json(200, { signed_in: !!tenant, email: tenant ? tenant.account_email : null });
  }
  if (event.httpMethod !== 'POST') return http.json(405, { error: 'method' });
  const body = http.parsePost(event);
  if (!body) return http.json(400, { error: 'bad_request' });

  if (body.action === 'request_link') {
    if (!mail.enabled()) return http.json(503, { error: 'email_unavailable' });
    const issued = await session.createLoginToken(body.email, http.clientIp(event), Date.now(), body.prefill);
    if (issued) {
      // The token sits in the URL fragment so it never reaches server logs, and is only
      // consumed by a POST so email link scanners cannot use it up.
      const result = await mail.send({
        to: issued.email,
        subject: `Your Trade Toolsmith sign-in code: ${issued.otp}`,
        text: `Your 6-digit verification code: ${issued.otp}\n\nEnter this code on the sign-up page, or open the one-time link below (expires in 15 minutes):\n\n${http.siteUrl()}/signup.html#token=${issued.token}\n\nIf you did not ask for this, you can ignore it.`
      });
      if (result && result.ok === false) console.error('sign-in email failed');
    }
    // Same reply either way, so addresses cannot be probed.
    return http.json(200, { ok: true });
  }

  if (body.action === 'verify') {
    const signedIn = await session.redeemLoginToken(body.token);
    if (!signedIn) {
      console.warn('sign-in link rejected', http.clientIp(event));
      return http.json(401, { error: 'link_invalid_or_expired' });
    }
    return http.json(200, { ok: true }, { 'Set-Cookie': session.sessionCookie(signedIn.session) });
  }

  if (body.action === 'verify_otp') {
    const signedIn = await session.redeemLoginOtp(body.email, body.code, http.clientIp(event));
    if (!signedIn) {
      console.warn('sign-in otp rejected', http.clientIp(event));
      return http.json(401, { error: 'code_invalid_or_expired' });
    }
    return http.json(200, { ok: true }, { 'Set-Cookie': session.sessionCookie(signedIn.session) });
  }

  if (body.action === 'logout') {
    await session.destroySession(event);
    return http.json(200, { ok: true }, { 'Set-Cookie': session.sessionCookie('', 0) });
  }
  return http.json(400, { error: 'unknown_action' });
};
