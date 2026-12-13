// Lead board JSON API. Protected by a per-client token in the URL.
// Read path is a single blob (the write-maintained snapshot); if a client's snapshot
// doesn't exist yet (pre-snapshot data), it's built once here and persisted — self-healing migration.
const { listLeads, readBoardSnapshot, mergeBoardEntry, getJson, putJson } = require('../lib/store');

exports.handler = async (event) => {
  const clientId = (event.queryStringParameters || {}).client || '';
  const token = (event.queryStringParameters || {}).token || '';
  // direct single-blob client read — the old listClients() scan cost 4 serial round trips
  // before the board data fetch even started
  const client = await getJson('clients/' + clientId, null);
  if (!client || !client.board_token || client.board_token !== token) {
    return { statusCode: 403, body: JSON.stringify({ error: 'forbidden' }) };
  }
  let mapped;
  const snap = await readBoardSnapshot(clientId);
  if (snap && snap.entries && Object.keys(snap.entries).length) {
    mapped = Object.values(snap.entries)
      .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  } else {
    // cold migration: legacy fan-out, then persist the snapshot so the next load is one read
    const leads = await listLeads(clientId);
    mapped = leads.map(l => ({
      phone: l.phone,
      name: l.convo.name || null,
      service: l.convo.service || null,
      urgency: l.convo.urgency || null,
      status: l.convo.status,
      summary: l.convo.summary || null,
      address: l.convo.address || null,
      updated_at: l.convo.updated_at,
      qualified: !!l.lead,
      outcome: (l.lead && l.lead.outcome) || l.convo.outcome || null,
      acked: !!l.convo.owner_ack_at,
      messages: (l.convo.messages || []).slice(-30).map(m => ({ direction: m.direction, body: m.body, at: m.at }))
    }));
    // single atomic write — concurrent mergeBoardEntry calls race read-modify-write and
    // annihilate each other's entries (verified in testing 2026-12-13: 21-entry snapshot
    // collapsed to 1). Build the whole snapshot in memory and write it once.
    const entries = {};
    for (const e of mapped) entries[e.phone] = e;
    await putJson('board/' + clientId, { v: 1, entries, updated_at: new Date().toISOString() });
  }
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  const stats = {
    total: mapped.length,
    week: mapped.filter(l => l.updated_at && new Date(l.updated_at).getTime() > weekAgo).length,
    booked: mapped.filter(l => l.outcome === 'booked').length,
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
