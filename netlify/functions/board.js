// Lead board JSON API. Protected by a per-client token in the URL.
// Read path is a single blob (the write-maintained snapshot); if a client's snapshot
// doesn't exist yet (pre-snapshot data), it's built once here and persisted — self-healing migration.
const { loadBoardEntries, getJson } = require('../lib/store');

exports.handler = async (event) => {
  const clientId = (event.queryStringParameters || {}).client || '';
  const token = (event.queryStringParameters || {}).token || '';
  // direct single-blob client read — the old listClients() scan cost 4 serial round trips
  // before the board data fetch even started
  const client = await getJson('clients/' + clientId, null);
  if (!client || !client.board_token || client.board_token !== token) {
    return { statusCode: 403, body: JSON.stringify({ error: 'forbidden' }) };
  }
  let mapped = (await loadBoardEntries(client.id)).map(entry => Object.assign({}, entry, {
    client_id: client.id,
    source: client.board_label || null
  }));
  const mergeIds = Array.isArray(client.board_merge) ? [...new Set(client.board_merge)] : [];
  for (const mergedId of mergeIds) {
    if (mergedId === client.id) continue;
    const mergedClient = await getJson('clients/' + mergedId, null);
    if (!mergedClient) continue;
    const entries = await loadBoardEntries(mergedId);
    mapped.push(...entries.map(entry => Object.assign({}, entry, {
      client_id: mergedId,
      source: mergedClient.board_label || mergedClient.business_name
    })));
  }
  mapped.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  const stats = {
    total: mapped.length,
    week: mapped.filter(l => l.updated_at && new Date(l.updated_at).getTime() > weekAgo).length,
    booked: mapped.filter(l => l.outcome === 'booked').length +
      mapped.reduce((total, lead) => total + (Array.isArray(lead.outcome_history)
        ? lead.outcome_history.filter(item => item.outcome === 'booked').length
        : 0), 0),
    active: mapped.filter(l => !l.outcome && l.status !== 'closed').length
  };
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=2' },
    body: JSON.stringify({
      business: client.business_name,
      stats,
      leads: mapped
    })
  };
};
