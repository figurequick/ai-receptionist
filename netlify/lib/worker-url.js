function workerBaseUrl(event = {}) {
  let base = '';
  try {
    const url = new URL(event.rawUrl);
    if (url.protocol === 'http:' || url.protocol === 'https:') base = url.origin;
  } catch (error) {}

  if (!base) {
    const headers = event.headers || {};
    const host = headers['x-forwarded-host'] || headers.host;
    if (host) base = `https://${host}`;
  }

  if (!base) base = process.env.DEPLOY_URL || 'https://tradetoolsmith.com';
  return base.replace(/\/+$/, '');
}

module.exports = { workerBaseUrl };
