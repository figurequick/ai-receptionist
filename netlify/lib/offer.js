// The approved commercial offer (owner directive, 2026-12-23) and the 10 founding slots.
const { readStrict, updateJson } = require('./store');

const FOUNDING_CAP = 10;
const formatMoney = cents => `$${(Number(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const OFFERS = {
  founding: { monthly_cents: 19700, setup_cents: 0, trial_price_cents: 0, trial_days: 30,
    summary: '' },
  standard: { monthly_cents: 29700, setup_cents: 0, trial_days: 0,
    summary: '' }
};
OFFERS.founding.summary = `${formatMoney(OFFERS.founding.trial_price_cents)} for your first ${OFFERS.founding.trial_days} days. Then ${formatMoney(OFFERS.founding.monthly_cents)}/month. ${OFFERS.founding.setup_cents === 0 ? 'No setup fee.' : `${formatMoney(OFFERS.founding.setup_cents)} one-time setup fee.`} Limited to the first ${FOUNDING_CAP} founding members.`;
OFFERS.standard.summary = OFFERS.standard.setup_cents === 0 ? `${formatMoney(OFFERS.standard.monthly_cents)}/month. No setup fee.` : `${formatMoney(OFFERS.standard.monthly_cents)}/month + ${formatMoney(OFFERS.standard.setup_cents)} one-time setup fee.`;
const KEY = 'offer/founding';

const empty = () => ({ members: {}, audit: [] });
const occupied = (book, except) => Object.keys(book.members).filter(id => id !== except).length;
const log = (book, tenant_id, action, at) => {
  book.audit = [...book.audit, { tenant_id, action, at: new Date(at).toISOString() }].slice(-500);
};

async function read() {
  const found = await readStrict(KEY);
  return found ? found.data : empty();
}

async function remaining() {
  return Math.max(0, FOUNDING_CAP - occupied(await read()));
}

// An expired hold is only freed after Stripe confirms that checkout can no longer complete,
// so a late webhook can never push membership past the cap.
async function reconcileExpired(sessionState, now) {
  const book = await read();
  const verdicts = {};
  for (const [id, member] of Object.entries(book.members)) {
    if (member.state !== 'reserved' || member.expires_at > now) continue;
    if (!member.session_id) { verdicts[id] = 'expired'; continue; }
    try { verdicts[id] = await sessionState(member.session_id); }
    catch (error) { console.error('founding reconcile failed', id, error.message); }
  }
  if (!Object.keys(verdicts).length) return;
  await updateJson(KEY, current => {
    const next = current || empty();
    let changed = false;
    for (const [id, verdict] of Object.entries(verdicts)) {
      const member = next.members[id];
      if (!member || member.state !== 'reserved' || member.expires_at > now) continue;
      if (verdict === 'complete') { member.state = 'confirmed'; log(next, id, 'confirmed-by-reconcile', now); changed = true; }
      if (verdict === 'expired') { delete next.members[id]; log(next, id, 'reservation-expired', now); changed = true; }
    }
    return changed ? next : undefined;
  });
}

async function reserve(tenantId, { sessionState, expiresAt, now = Date.now() }) {
  await reconcileExpired(sessionState, now);
  let ok = false;
  await updateJson(KEY, current => {
    ok = false;
    const book = current || empty();
    const mine = book.members[tenantId];
    ok = true;
    if (mine && mine.state === 'confirmed') return undefined;
    if (!mine && occupied(book) >= FOUNDING_CAP) { ok = false; return undefined; }
    book.members[tenantId] = { ...mine, state: 'reserved', expires_at: expiresAt };
    log(book, tenantId, 'reserved', now);
    return book;
  });
  return ok;
}

async function attachSession(tenantId, sessionId) {
  await updateJson(KEY, book => {
    if (!book || !book.members[tenantId] || book.members[tenantId].state !== 'reserved') return undefined;
    book.members[tenantId].session_id = sessionId;
    return book;
  });
}

async function confirm(tenantId, now = Date.now()) {
  let ok = false;
  await updateJson(KEY, current => {
    ok = false;
    const book = current || empty();
    const mine = book.members[tenantId];
    ok = true;
    if (mine && mine.state === 'confirmed') return undefined;
    if (!mine && occupied(book) >= FOUNDING_CAP) { ok = false; return undefined; }
    book.members[tenantId] = { ...mine, state: 'confirmed', confirmed_at: new Date(now).toISOString() };
    log(book, tenantId, 'confirmed', now);
    return book;
  });
  return ok;
}

// Releases an unfinished hold. Confirmed memberships need the explicit admin action.
async function release(tenantId, { admin = false, now = Date.now() } = {}) {
  await updateJson(KEY, book => {
    const mine = book && book.members[tenantId];
    if (!mine || (mine.state === 'confirmed' && !admin)) return undefined;
    delete book.members[tenantId];
    log(book, tenantId, admin ? 'released-by-admin' : 'released', now);
    return book;
  });
}

module.exports = { FOUNDING_CAP, OFFERS, read, remaining, reserve, attachSession, confirm, release };
