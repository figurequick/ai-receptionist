/* Trade Toolsmith analytics — consent-gated, no PII.
   PostHog key comes from Netlify env POSTHOG_KEY via the auth config endpoint.
   No key set = nothing loads. Replay is fully masked (all text + inputs).
   Page URLs are sent as path only: board links carry a private token in the
   query string and that must never leave the browser. */
(function () {
  'use strict';
  var ATTR = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
    'gclid', 'fbclid', 'msclkid'];
  var PII_KEY = /email|phone|name|address|transcript|recording|token|card|password|secret|body|message/i;

  function anonId() {
    try {
      var id = localStorage.getItem('tt_anon');
      if (!id) {
        id = 'anon-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
        localStorage.setItem('tt_anon', id);
      }
      return id;
    } catch (e) { return null; }
  }

  // First-touch attribution snapshot, sent to the server at signup so the
  // tenant record joins source -> activation -> paid.
  window.ttAttribution = function () {
    var out = {};
    try { out = JSON.parse(sessionStorage.getItem('tt_attr') || '{}'); } catch (e) {}
    var q = new URLSearchParams(location.search);
    ATTR.forEach(function (k) { if (q.get(k)) out[k] = q.get(k).slice(0, 160); });
    if (!out.landing_page) out.landing_page = location.pathname;
    if (!out.referrer && document.referrer) {
      try { out.referrer = new URL(document.referrer).hostname; } catch (e) {}
    }
    out.anonymous_id = anonId();
    try { sessionStorage.setItem('tt_attr', JSON.stringify(out)); } catch (e) {}
    return out;
  };
  window.ttAttribution();

  function consent() { try { return localStorage.getItem('tt_consent'); } catch (e) { return null; } }

  // Only plain, short, non-identifying values ever leave the browser.
  function cleanProps(props) {
    var clean = { page: location.pathname };
    Object.keys(props || {}).forEach(function (k) {
      if (PII_KEY.test(k)) return;
      var v = props[k];
      if (typeof v === 'string') {
        if (/@/.test(v) || /\+?\d[\d\s().-]{8,}\d/.test(v)) return; // looks like email/phone
        clean[k] = v.slice(0, 120);
      } else if (typeof v === 'number' && isFinite(v)) clean[k] = v;
      else if (typeof v === 'boolean') clean[k] = v;
    });
    return clean;
  }

  var queue = [];      // [event, cleanProps] waiting for consent + PostHog
  var identifyQueue = null;

  window.ttCapture = function (event, props) {
    if (!event || consent() === 'no') return;
    var clean = cleanProps(props);
    if (window.posthog && window.posthog.capture) window.posthog.capture(String(event).slice(0, 80), clean);
    else if (queue.length < 60) queue.push([String(event).slice(0, 80), clean]);
  };

  // Identify with a non-identifying id only (our anonymous id by default).
  // An email or phone passed by mistake is refused, never sent.
  window.ttIdentify = function (id, props) {
    if (consent() === 'no') return;
    var safeId = (typeof id === 'string' && id && !/@/.test(id) && !/\+?\d{10,}/.test(id))
      ? id.slice(0, 80) : anonId();
    if (!safeId) return;
    var clean = cleanProps(props);
    if (window.posthog && window.posthog.identify) window.posthog.identify(safeId, clean);
    else identifyQueue = [safeId, clean];
  };

  // Events fired by inline page scripts before this deferred file loaded.
  (window.ttPendingEvents || []).forEach(function (e) {
    if (Array.isArray(e)) window.ttCapture(e[0], e[1]);
  });
  window.ttPendingEvents = [];
  if (window.ttPendingIdentify) {
    window.ttIdentify(window.ttPendingIdentify[0], window.ttPendingIdentify[1]);
    window.ttPendingIdentify = null;
  }

  // Key actions on pages we do not hand-instrument (signup, setup).
  // Names describe the tap, not a success we cannot see from here.
  var CLICK_EVENTS = {
    'otp-verify': 'signup_code_submitted',
    'google-btn': 'signup_google_clicked',
    'quick-start-btn': 'setup_quick_start_clicked',
    'wizard-next': 'setup_next_clicked',
    'wizard-back': 'setup_back_clicked',
    'complete': 'setup_complete_clicked',
    'places-search-btn': 'setup_places_search_clicked'
  };
  var SUBMIT_EVENTS = {
    'signup-form': 'signup_submitted',
    'setup-form': 'setup_submitted'
  };
  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-tt-event],button,a') : null;
    if (!el) return;
    var named = el.getAttribute && el.getAttribute('data-tt-event');
    if (named) { window.ttCapture(named, {}); return; }
    if (el.id && CLICK_EVENTS[el.id]) window.ttCapture(CLICK_EVENTS[el.id], {});
  }, true);
  document.addEventListener('submit', function (e) {
    var id = e.target && e.target.id;
    if (id && SUBMIT_EVENTS[id]) window.ttCapture(SUBMIT_EVENTS[id], {});
  }, true);

  function loadPostHog() {
    fetch('/.netlify/functions/auth?config=1').then(function (r) { return r.json(); })
      .then(function (cfg) {
        var key = cfg && cfg.posthog_key;
        if (!key) return; // POSTHOG_KEY not set yet — stay dark, no fake key
        var s = document.createElement('script');
        s.async = true;
        s.src = 'https://us-assets.i.posthog.com/static/array.js';
        s.onload = function () {
          window.posthog.init(key, {
            api_host: 'https://us.i.posthog.com',
            person_profiles: 'identified_only',
            autocapture: false,
            capture_pageview: false, // sent manually below, path only
            session_recording: { maskAllInputs: true, maskTextSelector: '*' }
          });
          if (identifyQueue) {
            window.posthog.identify(identifyQueue[0], identifyQueue[1]);
            identifyQueue = null;
          }
          window.posthog.capture('$pageview', {
            $current_url: location.origin + location.pathname,
            $pathname: location.pathname,
            page: location.pathname
          });
          queue.forEach(function (q) { window.posthog.capture(q[0], q[1]); });
          queue = [];
        };
        document.head.appendChild(s);
      }).catch(function () {});
  }

  // App screens (Lead Board, account) never get a cookie banner over the work.
  var isAppScreen = /^\/(board|account)(\.html)?$/.test(location.pathname);
  if (consent() === 'yes') loadPostHog();
  else if (!isAppScreen && consent() !== 'no' && !document.getElementById('consent')) {
    var b = document.createElement('div');
    b.id = 'consent';
    b.setAttribute('role', 'region');
    b.setAttribute('aria-label', 'Cookie choices');
    b.style.cssText = 'position:fixed;left:16px;right:16px;bottom:16px;z-index:80;max-width:560px;margin:0 auto;background:#0b1b2b;color:#eef4fa;padding:16px 18px;border-radius:14px;box-shadow:0 10px 40px rgba(0,0,0,.35);font-size:14.5px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;font-family:system-ui,sans-serif';
    b.innerHTML = '<span style="flex:1 1 260px">We use cookies to see where signup gets stuck and fix it. <a href="/privacy.html" style="color:#ffc79a;text-decoration:underline">Privacy</a></span>' +
      '<button type="button" data-c="no" style="min-height:44px;min-width:44px;padding:10px 18px;border-radius:10px;border:1px solid #8fb0cc;background:transparent;color:#eef4fa;cursor:pointer">Decline</button>' +
      '<button type="button" data-c="yes" style="min-height:44px;min-width:44px;padding:10px 18px;border-radius:10px;border:0;background:#9a3412;color:#fff;font-weight:700;cursor:pointer">Accept</button>';
    b.addEventListener('click', function (e) {
      var v = e.target.getAttribute('data-c');
      if (!v) return;
      try { localStorage.setItem('tt_consent', v); } catch (x) {}
      b.remove();
      if (v === 'yes') loadPostHog();
      else { queue = []; identifyQueue = null; }
    });
    document.body.appendChild(b);
  }
})();
