// Weekly automated data backup — snapshots every key in the primary blob store into a
// separate backup store ('lead-response-backup'), partitioned by date, 4-week retention.
// Protects the realistic failure mode: accidental deletion/corruption of primary keys
// (bad migration, admin error, merge bug) — NOT platform loss (blobs itself is replicated).
// Self-contained: no external secrets, no manual runs.
const { getStore } = require('@netlify/blobs');
const { getJson, putJson } = require('../lib/store');

const primary = () => {
  try { return getStore('lead-response'); }
  catch (e) { return getStore({ name: 'lead-response', siteID: process.env.NETLIFY_SITE_ID, token: process.env.NETLIFY_API_TOKEN }); }
};
const backup = () => {
  try { return getStore('lead-response-backup'); }
  catch (e) { return getStore({ name: 'lead-response-backup', siteID: process.env.NETLIFY_SITE_ID, token: process.env.NETLIFY_API_TOKEN }); }
};

exports.handler = async () => {
  const date = new Date().toISOString().slice(0, 10);
  const p = primary(), b = backup();
  let copied = 0, bytes = 0, errors = 0;
  const beats = (await getJson('system/cron-heartbeats', {})) || {};
  beats['data-backup'] = new Date().toISOString();
  await putJson('system/cron-heartbeats', beats);

  // snapshot every key
  let cursor;
  do {
    const page = await p.list({ cursor });
    for (const blob of page.blobs) {
      try {
        const data = await p.get(blob.key);
        if (data != null) {
          await b.set(`${date}/${blob.key}`, data);
          copied++;
          bytes += data.length;
        }
      } catch (e) { errors++; console.error('copy failed', blob.key, e.message); }
    }
    cursor = page.cursor;
  } while (cursor);

  // retention: drop snapshots older than 4 weeks
  const cutoff = new Date(Date.now() - 28 * 86400000).toISOString().slice(0, 10);
  let pruned = 0;
  const dirs = new Set();
  let bcursor;
  do {
    const page = await b.list({ cursor: bcursor });
    for (const blob of page.blobs) {
      const day = blob.key.slice(0, 10);
      if (day < cutoff) { try { await b.delete(blob.key); pruned++; } catch (e) {} }
    }
    bcursor = page.cursor;
  } while (bcursor);

  console.log(`backup ${date}: ${copied} keys copied (${Math.round(bytes/1024)}KB), ${errors} errors, ${pruned} pruned`);
  await putJson('system/backup-last', {
    date,
    copied,
    errors,
    pruned,
    bytes,
    at: new Date().toISOString()
  });
  return { statusCode: errors ? 500 : 200, body: JSON.stringify({ copied, errors, pruned }) };
};
