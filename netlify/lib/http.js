async function fetchWithTimeout(url, options = {}, timeoutMs = 10000, fetchImpl = globalThis.fetch) {
  if (!fetchImpl) throw new Error('fetch is unavailable');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { fetchWithTimeout };
