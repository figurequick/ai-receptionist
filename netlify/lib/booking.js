// Real appointment booking. A caller is told "confirmed" only after Zoho accepts the booking and
// reading it back agrees; anything uncertain is reported as pending.
const crypto = require('crypto');
const store = require('./store');
const tenants = require('./tenants');
const zoho = require('./zoho');
const { notifyOwner } = require('./notify');

const MAX_OPTIONS = 4;

async function config(tenantId) {
  const tenant = await tenants.get(tenantId);
  if (!tenant || !tenant.booking.validated_at) return null;
  return { ...tenant.booking, timezone: tenant.setup.data.timezone };
}

const today = timezone => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());

function validDate(date, timezone) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) && date >= today(timezone);
}

// Saves the customer's service and staff choice only if Zoho really offers that pair.
async function select(tenantId, { workspace_id, service_id, staff_id }) {
  const offered = await zoho.services(tenantId, String(workspace_id || ''));
  const service = offered.find(s => String(s.id) === String(service_id));
  if (!service || service.service_type && service.service_type !== 'APPOINTMENT') return false;
  const staff = (await zoho.staffs(tenantId, service.id)).find(s => String(s.id) === String(staff_id));
  if (!staff) return false;
  await tenants.update(tenantId, t => {
    t.booking = {
      provider: 'zoho', workspace_id: String(workspace_id), service_id: String(service.id), staff_id: String(staff.id),
      service_name: service.name, staff_name: staff.name, validated_at: new Date().toISOString()
    };
    return t;
  });
  return true;
}

async function checkAvailability(tenantId, date) {
  const cfg = await config(tenantId);
  if (!cfg) return { status: 'unavailable', message: 'Online booking is not set up. Take the details and say the team will call to schedule.' };
  if (!validDate(date, cfg.timezone)) return { status: 'invalid', message: 'Ask for a date today or later.' };
  try {
    const slots = await zoho.availableSlots(tenantId, cfg, date, cfg.timezone);
    return slots.length
      ? { status: 'ok', date, service: cfg.service_name, open_times: slots.slice(0, MAX_OPTIONS), all_open_times: slots }
      : { status: 'full', date, message: 'Nothing is open that day. Offer to check another day.' };
  } catch (error) {
    console.error('availability failed', tenantId, error.message);
    return { status: 'error', message: 'The calendar cannot be reached. Take the details and say the appointment is NOT confirmed yet; the team will call.' };
  }
}

async function record(tenantId, booking) {
  await store.updateJson(`bookings/${tenantId}`, items =>
    [...(items || []).filter(b => b.key !== booking.key), booking].slice(-500));
}

const PENDING = 'Tell the caller the appointment is NOT confirmed yet and the team will call to confirm it.';

async function book(client, request) {
  const tenantId = client.id;
  const cfg = await config(tenantId);
  const { date, time, name, phone, address, job, email, callId } = request;
  if (!cfg) return { status: 'pending', message: PENDING };
  if (!validDate(date, cfg.timezone) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    return { status: 'invalid', message: 'Ask which open time the caller wants.' };
  }
  if (!name || !phone) return { status: 'invalid', message: 'Get the caller name and phone number first.' };

  const key = crypto.createHash('sha256').update(`${callId}|${date}|${time}`).digest('hex').slice(0, 24);
  const slotKey = `slot-locks/${tenantId}/${date}_${time.replace(':', '')}`;
  let owner = null;
  await store.updateJson(slotKey, current => {
    owner = current ? current.key : key;
    return current ? undefined : { key, at: new Date().toISOString() };
  });
  if (owner !== key) return { status: 'taken', message: 'That time was just taken. Offer another time.' };

  // A retried function call must not create a second appointment.
  const previous = ((await store.getJson(`bookings/${tenantId}`, [])) || []).find(b => b.key === key);
  if (previous && ['confirmed', 'pending', 'needs_review'].includes(previous.status)) return previous.status === 'confirmed'
    ? { status: 'confirmed', booking_id: previous.booking_id, date, time }
    : { status: 'pending', message: PENDING };

  const base = {
    key, call_id: callId, date, time, timezone: cfg.timezone, name, phone, address: address || '',
    job: job || '', service_name: cfg.service_name, created_at: new Date().toISOString()
  };
  let submitted = false;
  try {
    const slots = await zoho.availableSlots(tenantId, cfg, date, cfg.timezone);
    if (!slots.includes(time)) {
      await store.deleteKey(slotKey);
      return { status: 'taken', message: 'That time is not available. Offer another time.', open_times: slots.slice(0, MAX_OPTIONS) };
    }
    await record(tenantId, { ...base, status: 'pending' });
    submitted = true;
    const bookingId = await zoho.book(tenantId, cfg, {
      date, time, timezone: cfg.timezone,
      // Zoho requires an email. Without the caller's, its notice goes to the business.
      customer: { name, phone_number: phone, email: email || client.owner_email },
      notes: `${job || 'Service request'} | ${address || 'no address'} | booked by AI receptionist`
    });
    if (!bookingId) {
      await record(tenantId, { ...base, status: 'declined' });
      await store.deleteKey(slotKey);
      return { status: 'taken', message: 'The calendar did not accept that time. Offer another time.' };
    }
    const check = await zoho.getAppointment(tenantId, bookingId);
    if (check.booking_id !== bookingId || /cancel/i.test(check.status || '')) throw new Error('booking could not be verified');
    await record(tenantId, { ...base, status: 'confirmed', booking_id: bookingId });
    await notifyOwner(client, {
      kind: 'booking',
      subject: `Appointment booked: ${date} ${time} — ${name}`,
      text: `${name} (${phone}) booked ${cfg.service_name} on ${date} at ${time} (${cfg.timezone}).\nJob: ${job || 'not given'}\nAddress: ${address || 'not given'}\nZoho booking: ${bookingId}`
    });
    return { status: 'confirmed', booking_id: bookingId, date, time };
  } catch (error) {
    console.error('booking failed', tenantId, error.message);
    // After submission the outcome is unknown: keep the slot held so it cannot be booked twice.
    if (!submitted) await store.deleteKey(slotKey);
    await record(tenantId, { ...base, status: submitted ? 'needs_review' : 'failed' });
    await notifyOwner(client, {
      kind: 'booking-unconfirmed',
      subject: `CONFIRM BY PHONE: appointment request ${date} ${time} — ${name}`,
      text: `${name} (${phone}) asked for ${date} at ${time}, but Zoho did not confirm it. Check Zoho Bookings and call the customer.\nJob: ${job || 'not given'}\nAddress: ${address || 'not given'}`
    });
    return { status: 'pending', message: PENDING };
  }
}

// Picks up cancellations made directly in Zoho for upcoming appointments.
async function list(tenantId, { refresh = false } = {}) {
  const items = (await store.getJson(`bookings/${tenantId}`, [])) || [];
  if (refresh) {
    const cfg = await config(tenantId);
    const upcoming = cfg ? items.filter(b => b.status === 'confirmed' && b.date >= today(cfg.timezone)).slice(-5) : [];
    for (const booking of upcoming) {
      try {
        const current = await zoho.getAppointment(tenantId, booking.booking_id);
        if (/cancel/i.test(current.status || '')) {
          booking.status = 'cancelled';
          await record(tenantId, booking);
          await store.deleteKey(`slot-locks/${tenantId}/${booking.date}_${booking.time.replace(':', '')}`);
        }
      } catch (error) { console.error('booking refresh failed', tenantId, error.message); }
    }
  }
  return items;
}

async function cancel(tenantId, bookingId) {
  const booking = (await list(tenantId)).find(b => b.booking_id === bookingId);
  if (!booking) return false;
  await zoho.cancelAppointment(tenantId, bookingId);
  await record(tenantId, { ...booking, status: 'cancelled' });
  await store.deleteKey(`slot-locks/${tenantId}/${booking.date}_${booking.time.replace(':', '')}`);
  return true;
}

module.exports = { select, checkAvailability, book, list, cancel };
