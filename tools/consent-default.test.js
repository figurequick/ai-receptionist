const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../site/assets/app.js'), 'utf8');

function makePage(consent) {
  const values = new Map();
  if (consent !== undefined) values.set('tt_consent', consent);
  const created = [];
  const facebookScripts = [];
  const googleScripts = [];
  const bodyChildren = [];
  const referenceScript = { parentNode: { insertBefore: script => facebookScripts.push(script) } };

  function createElement(tagName) {
    const element = {
      tagName,
      style: {},
      listeners: {},
      setAttribute(name, value) { this[name] = value; },
      addEventListener(name, handler) { this.listeners[name] = handler; },
      remove() {
        this.removed = true;
        const index = bodyChildren.indexOf(this);
        if (index !== -1) bodyChildren.splice(index, 1);
      }
    };
    created.push(element);
    return element;
  }

  const document = {
    body: { appendChild: element => bodyChildren.push(element) },
    head: { appendChild: script => googleScripts.push(script) },
    createElement,
    getElementsByTagName: name => name === 'script' ? [referenceScript] : [],
    getElementById: () => null,
    querySelectorAll: () => []
  };
  const localStorage = {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value))
  };
  const context = {
    document,
    localStorage,
    navigator: { userAgent: 'consent-default-test' },
    dataLayer: [],
    uetq: [],
    Event: function Event(name) { this.type = name; },
    dispatchEvent: () => {},
    addEventListener: () => {}
  };
  context.window = context;
  vm.runInNewContext(source, context, { filename: 'site/assets/app.js' });
  return { context, values, created, facebookScripts, googleScripts, bodyChildren };
}

function queuedCalls(context) {
  return Array.from(context.fbq.queue, call => Array.from(call));
}

function gtagEvents(context) {
  return context.dataLayer
    .map(entry => Array.from(entry))
    .filter(args => args[0] === 'event');
}

const unset = makePage(undefined);
assert.deepEqual(queuedCalls(unset.context).slice(0, 2), [
  ['init', '1443347537882599'],
  ['track', 'PageView']
]);
assert.equal(unset.facebookScripts[0].src, 'https://connect.facebook.net/en_US/fbevents.js');
assert.ok(unset.googleScripts[0].src.includes('googletagmanager.com/gtag/js?id=G-JBK7G517VY'));
assert.equal(unset.bodyChildren.length, 1);
assert.match(unset.bodyChildren[0].innerHTML, /We use cookies to measure our ads\./);
assert.match(unset.bodyChildren[0].innerHTML, />Decline</);
assert.match(unset.bodyChildren[0].innerHTML, />OK</);

const declinedBeforeVisit = makePage('no');
assert.equal(declinedBeforeVisit.context.fbq, undefined);
assert.equal(declinedBeforeVisit.created.length, 0);
assert.equal(declinedBeforeVisit.bodyChildren.length, 0);
assert.equal(declinedBeforeVisit.context.TT_NO_TRACK, true);

const accepted = makePage('yes');
assert.deepEqual(queuedCalls(accepted.context).slice(0, 2), [
  ['init', '1443347537882599'],
  ['track', 'PageView']
]);
assert.equal(accepted.bodyChildren.length, 0);
accepted.context.ttTrack('headline_view');
assert.equal(queuedCalls(accepted.context).length, 2);
assert.ok(gtagEvents(accepted.context).some(args => args[1] === 'headline_view'));

const declinedDuringVisit = makePage(undefined);
const banner = declinedDuringVisit.bodyChildren[0];
banner.listeners.click({ target: { getAttribute: name => name === 'data-c' ? 'no' : null } });
assert.equal(declinedDuringVisit.values.get('tt_consent'), 'no');
assert.equal(banner.removed, true);
assert.equal(declinedDuringVisit.context.TT_NO_TRACK, true);
assert.ok(queuedCalls(declinedDuringVisit.context).some(args => args[0] === 'consent' && args[1] === 'revoke'));
assert.equal(declinedDuringVisit.context['ga-disable-G-JBK7G517VY'], true);
const uetqCalls = Array.from(declinedDuringVisit.context.uetq).slice(-3);
assert.deepEqual(uetqCalls.slice(0, 2), ['consent', 'update']);
assert.equal(uetqCalls[2].ad_storage, 'denied');
const fbqCountAfterDecline = declinedDuringVisit.context.fbq.queue.length;
const dataLayerCountAfterDecline = declinedDuringVisit.context.dataLayer.length;
declinedDuringVisit.context.ttTrack('cta_click', { cta: 'demo-line' });
assert.equal(declinedDuringVisit.context.fbq.queue.length, fbqCountAfterDecline);
assert.equal(declinedDuringVisit.context.dataLayer.length, dataLayerCountAfterDecline);

console.log('consent default, stored choices, decline revocation, and standard-only Meta tracking passed');
