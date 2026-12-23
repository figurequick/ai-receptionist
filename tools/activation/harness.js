// In-memory stand-in for @netlify/blobs with atomic conditional writes and fault injection.
// Require this before any netlify/ module. Nothing here touches the network.
const Module = require('module');

const data = new Map();
const faults = { read: new Map(), write: new Map() };
let version = 0;
let connected = false;
const tick = () => new Promise(resolve => setImmediate(resolve));

function fail(kind, key) {
  const left = faults[kind].get(key);
  if (!left) return;
  faults[kind].set(key, left - 1);
  throw new Error(`injected ${kind} failure for ${key}`);
}

function connectLambda() { connected = true; }
function resetInvocation() { connected = false; }

function getStore(options) {
  if (typeof options === 'string' && !connected) {
    const error = new Error('The environment has not been configured to use Netlify Blobs');
    error.name = 'MissingBlobsEnvironmentError';
    throw error;
  }
  const prefix = (typeof options === 'string' ? options : options.name) + ':';
  const read = async key => { await tick(); fail('read', key); return data.get(prefix + key) || null; };
  const parse = (entry, type) => !entry ? null : type === 'json' ? JSON.parse(entry.body) : entry.body;
  const write = async (key, body, condition = {}) => {
    await tick();
    fail('write', key);
    const existing = data.get(prefix + key);
    if (condition.onlyIfNew && existing) return { modified: false };
    if (condition.onlyIfMatch && (!existing || existing.etag !== condition.onlyIfMatch)) return { modified: false };
    const etag = `"v${++version}"`;
    data.set(prefix + key, { body, etag });
    return { modified: true, etag };
  };
  return {
    get: async (key, opts = {}) => parse(await read(key), opts.type),
    getWithMetadata: async (key, opts = {}) => {
      const entry = await read(key);
      return entry ? { data: parse(entry, opts.type), etag: entry.etag } : null;
    },
    set: (key, value, condition) => write(key, String(value), condition),
    setJSON: (key, value, condition) => write(key, JSON.stringify(value), condition),
    delete: async key => { await tick(); data.delete(prefix + key); },
    list: async ({ prefix: keyPrefix = '' } = {}) => ({
      blobs: [...data.keys()].filter(k => k.startsWith(prefix + keyPrefix)).map(k => ({ key: k.slice(prefix.length) }))
    })
  };
}

const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === '@netlify/blobs') return { getStore, connectLambda };
  return load.call(this, request, ...rest);
};

module.exports = {
  data,
  reset() { data.clear(); faults.read.clear(); faults.write.clear(); resetInvocation(); },
  resetInvocation,
  failReads: (key, times = 1) => faults.read.set(key, times),
  failWrites: (key, times = 1) => faults.write.set(key, times),
  peek: key => { const e = data.get('lead-response:' + key); return e ? JSON.parse(e.body) : null; },
  poke: (key, value) => data.set('lead-response:' + key, { body: JSON.stringify(value), etag: `"v${++version}"` })
};
