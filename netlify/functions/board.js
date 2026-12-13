// Lead board JSON API. Protected by a per-client token in the URL.
const { listClients, listLeads } = require('../lib/store');

exports.handler = async (event) => {
  const clientId = (event.queryStringParameters || {}).client || '';
  const token = (event.queryStringParameters || {}).token || '';
  const clients = await listClients();
  const client = clients.find(c => c.id === clientId);
  if (!client || !client.board_token || client.board_token !== token) {
    return { statusCode: 403, body: JSON.stringify({ error: 'forbidden' }) };
  }
  const leads = await listLeads(clientId);
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  const mapped = leads.map(l => ({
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
  const stats = {
    total: mapped.length,
    week: mapped.filter(l => l.updated_at && new Date(l.updated_at).getTime() > weekAgo).length,
    booked: mapped.filter(l => l.outcome === 'booked').length,
    active: mapped.filter(l => !l.outcome && l.status !== 'closed').length
  };
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      business: client.business_name,
      stats,
      leads: mapped
    })
  };
};
