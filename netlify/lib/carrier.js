// Carrier matching & conditional call forwarding helper.
const { formatPhone } = require('./phone');
// Uses combined **004*1[number]# for T-Mobile & AT&T Wireless so one tap sets busy,
// no-answer, and unreachable forwarding together, plus **61*...**15# for the iOS ring-timer race.
const VALID_RING_SECONDS = [10, 15, 20, 25, 30];

const PROVIDER_LABELS = {
  verizon: 'Verizon Wireless',
  att_wireless: 'AT&T Wireless',
  att_phone: 'AT&T Phone / Phone Advanced',
  tmobile: 'T-Mobile',
  ringcentral: 'RingCentral',
  grasshopper: 'Grasshopper',
  openphone: 'OpenPhone / Quo',
  vonage: 'Vonage Enterprise',
  voip: 'VoIP phone system',
  unknown: 'your phone provider'
};

const PORTAL_URLS = {
  openphone: 'https://my.openphone.com/settings/phone-numbers',
  ringcentral: 'https://service.ringcentral.com/',
  grasshopper: 'https://app.grasshopper.com/',
  vonage: 'https://admin.vonage.com/'
};

function digits10(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  return d.length === 10 ? d : '';
}

function normalizeRingSeconds(val) {
  const n = Number(val);
  return VALID_RING_SECONDS.includes(n) ? n : 20;
}

function matchProvider(carrierName, lineType) {
  const name = String(carrierName || '').toLowerCase();
  const type = String(lineType || '').toLowerCase();
  if (/verizon|cellco|vzw|visible/.test(name)) return 'verizon';
  if (/t-mobile|tmobile|metro ?pcs|metropcs|sprint|mint mobile|google fi/.test(name)) return 'tmobile';
  if (/at&t|att mobility|cingular|cricket/.test(name)) {
    return type === 'landline' ? 'att_phone' : 'att_wireless';
  }
  if (/ringcentral/.test(name)) return 'ringcentral';
  if (/grasshopper/.test(name)) return 'grasshopper';
  if (/openphone|quo\b/.test(name)) return 'openphone';
  if (/vonage/.test(name)) return 'vonage';
  if (type === 'voip' || type === 'fixedvoip' || type === 'nonfixedvoip') return 'voip';
  return 'unknown';
}

const encHash = code => `tel:${code.replace(/#/g, '%23')}`;

function forwardingCodes(provider, receptionistNumber, ringSeconds = 20) {
  const n = digits10(receptionistNumber);
  const sec = normalizeRingSeconds(ringSeconds);
  const portalUrl = PORTAL_URLS[provider] || '';
  if (!n) {
    return {
      primary: '',
      primary_tel: '',
      undo: '',
      undo_tel: '',
      portal_url: portalUrl,
      supports_ring_delay: provider === 'tmobile' || provider === 'att_wireless',
      codes: [],
      note: ''
    };
  }
  if (provider === 'verizon') {
    return {
      primary: `*71${n}`,
      primary_tel: `tel:*71${n}`,
      undo: '*73',
      undo_tel: 'tel:*73',
      portal_url: '',
      supports_ring_delay: false,
      codes: [{ label: 'Unanswered / busy / unreachable', code: `*71${n}`, tel: `tel:*71${n}` }],
      note: 'Verizon uses its built-in ring delay (about 4–5 rings). Dial from your Verizon phone and press Call.'
    };
  }
  if (provider === 'tmobile') {
    const combined = `**004*1${n}#`;
    const timerCode = sec === 20 ? `**61*1${n}**15#` : `**61*1${n}**${sec}#`;
    return {
      primary: combined,
      primary_tel: encHash(combined),
      undo: '##004#',
      undo_tel: encHash('##004#'),
      portal_url: '',
      supports_ring_delay: true,
      codes: [
        { label: 'All conditional rules (recommended)', code: combined, tel: encHash(combined) },
        { label: `iPhone ring-timer override (${sec === 20 ? 15 : sec}s)`, code: timerCode, tel: encHash(timerCode) },
        { label: 'When busy only', code: `**67*1${n}#`, tel: encHash(`**67*1${n}#`) },
        { label: 'Unreachable / off only', code: `**62*1${n}#`, tel: encHash(`**62*1${n}#`) }
      ],
      note: 'Turn off Wi-Fi Calling briefly if codes fail. On iPhone, turn off Live Voicemail (Settings > Apps > Phone > Live Voicemail) so missed calls forward first.'
    };
  }
  if (provider === 'att_wireless') {
    const combined = `**004*1${n}#`;
    const timerCode = sec === 20 ? `**61*1${n}**15#` : `**61*1${n}**${sec}#`;
    return {
      primary: combined,
      primary_tel: encHash(combined),
      undo: '##004#',
      undo_tel: encHash('##004#'),
      portal_url: '',
      supports_ring_delay: true,
      codes: [
        { label: 'All conditional rules (recommended)', code: combined, tel: encHash(combined) },
        { label: `iPhone ring-timer override (${sec === 20 ? 15 : sec}s)`, code: timerCode, tel: encHash(timerCode) },
        { label: 'When busy only', code: `**67*1${n}#`, tel: encHash(`**67*1${n}#`) },
        { label: 'Unreachable / off only', code: `**62*1${n}#`, tel: encHash(`**62*1${n}#`) }
      ],
      note: 'Turn off Wi-Fi Calling briefly if codes fail. On iPhone, turn off Live Voicemail (Settings > Apps > Phone > Live Voicemail) so missed calls forward first.'
    };
  }
  if (provider === 'att_phone') {
    return {
      primary: `*92${n}#`,
      primary_tel: encHash(`*92${n}#`),
      undo: '*93#',
      undo_tel: encHash('*93#'),
      portal_url: '',
      supports_ring_delay: false,
      codes: [
        { label: 'Unanswered', code: `*92${n}#`, tel: encHash(`*92${n}#`) },
        { label: 'When busy', code: `*90${n}#`, tel: encHash(`*90${n}#`) }
      ],
      note: 'For AT&T Phone / Phone Advanced landlines (not AT&T Wireless).'
    };
  }
  return {
    primary: receptionistNumber,
    primary_tel: '',
    undo: '',
    undo_tel: '',
    portal_url: portalUrl,
    supports_ring_delay: false,
    codes: [],
    note: `In your ${PROVIDER_LABELS[provider] || 'phone provider'} portal, forward busy/unanswered calls to ${formatPhone(receptionistNumber)}. You can disable forwarding anytime in that same menu.`
  };
}

function describeCarrier(carrierName, lineType, receptionistNumber, ringSeconds = 20, overrideProvider = '') {
  const provider = Object.prototype.hasOwnProperty.call(PROVIDER_LABELS, overrideProvider) && overrideProvider !== 'unknown'
    ? overrideProvider
    : matchProvider(carrierName, lineType);
  const label = (overrideProvider && PROVIDER_LABELS[overrideProvider]) || carrierName || PROVIDER_LABELS[provider];
  const info = forwardingCodes(provider, receptionistNumber, ringSeconds);
  return {
    carrier: carrierName || null,
    line_type: lineType || null,
    provider,
    label,
    ...info
  };
}

function buildForwardingSms(desc, receptionistNumber, handoffUrl = '') {
  const lines = ['Forwarding setup - Trade Toolsmith'];
  if (desc.provider !== 'unknown' && desc.label) lines.push(`Provider: ${desc.label}`);
  if (desc.primary && desc.primary_tel) {
    lines.push(`One-tap setup: ${desc.primary}`);
    lines.push('Dial this code on your business phone and press Call.');
    const timer = (desc.codes || []).find(c => /ring-timer/i.test(c.label || ''));
    if (timer) lines.push(`iPhone ring-timer option: ${timer.code}`);
    if (desc.undo) lines.push(`Turn forwarding off anytime: ${desc.undo}`);
  } else {
    lines.push(`Forward unanswered/busy calls to: ${formatPhone(receptionistNumber)}`);
    if (desc.portal_url) lines.push(`Settings: ${desc.portal_url}`);
  }
  lines.push('iPhone tip: Settings > Apps > Phone > Live Voicemail > Off.');
  if (handoffUrl) lines.push(`Open setup on this phone: ${handoffUrl}`);
  return lines.join('\n');
}

module.exports = {
  VALID_RING_SECONDS,
  PROVIDER_LABELS,
  PORTAL_URLS,
  digits10,
  normalizeRingSeconds,
  matchProvider,
  forwardingCodes,
  describeCarrier,
  buildForwardingSms
};
