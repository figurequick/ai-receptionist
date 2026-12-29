// Google Sign-In (OAuth 2.0 authorization code flow).
const crypto = require('crypto');
const http = require('../lib/http');
const session = require('../lib/session');

const REDIRECT = 'https://tradetoolsmith.com/.netlify/functions/auth-google-callback';
const redirect = (location, extra = {}) => ({ statusCode: 302, headers: { Location: location, 'Cache-Control': 'no-store', ...extra }, body: '' });

exports.handler = async event => {
  if (!http.enabled()) return http.json(404, { error: 'not_found' });
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) return redirect('/signup.html?google=unavailable');
  const q = event.queryStringParameters || {};
  if (!q.code) {
    const state = crypto.randomBytes(16).toString('hex');
    const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: clientId, redirect_uri: REDIRECT, response_type: 'code',
      scope: 'openid email profile', state, prompt: 'select_account'
    }).toString();
    return redirect(url, { 'Set-Cookie': `tt_google_state=${state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600` });
  }
  const cookies = String(event.headers.cookie || '');
  const expected = (cookies.match(/tt_google_state=([a-f0-9]+)/) || [])[1];
  if (!expected || q.state !== expected) return redirect('/signup.html?google=state_mismatch');
  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: q.code, client_id: clientId, client_secret: clientSecret, redirect_uri: REDIRECT, grant_type: 'authorization_code' }),
      signal: AbortSignal.timeout(8000)
    });
    if (!tokenRes.ok) return redirect('/signup.html?google=failed');
    const tokens = await tokenRes.json();
    const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(8000)
    });
    if (!infoRes.ok) return redirect('/signup.html?google=failed');
    const info = await infoRes.json();
    const email = session.normalizeEmail(info.email);
    if (!email || info.email_verified === false) return redirect('/signup.html?google=failed');
    const signedIn = await session.issueSessionForEmail(email);
    return redirect('/setup.html', { 'Set-Cookie': session.sessionCookie(signedIn.session) });
  } catch (err) {
    console.error('google sign-in failed', err.message);
    return redirect('/signup.html?google=failed');
  }
};
