"""Builds site/index.html and one page per trade from content/*.json + templates/. Run: python3 tools/build.py"""
import json, math, time, pathlib, subprocess
from jinja2 import Environment, FileSystemLoader, select_autoescape
from markupsafe import Markup, escape
R = pathlib.Path(__file__).resolve().parent.parent
OFFERS = json.loads(subprocess.check_output(
    ['node', '-e', "process.stdout.write(JSON.stringify(require('./netlify/lib/offer.js').OFFERS))"],
    cwd=R, text=True))

def format_cents(cents):
    amount = cents / 100
    return f"${amount:,.2f}".rstrip('0').rstrip('.') if amount % 1 else f"${amount:,.0f}"

PRICING = {
    'founding_monthly': format_cents(OFFERS['founding']['monthly_cents']),
    'standard_monthly': format_cents(OFFERS['standard']['monthly_cents']),
    'standard_setup': format_cents(OFFERS['standard']['setup_cents']),
    'founding_setup': format_cents(OFFERS['founding']['setup_cents']),
    'founding_trial_price': format_cents(OFFERS['founding']['trial_price_cents']),
    'founding_trial_days': str(OFFERS['founding']['trial_days']),
}

def offer_copy():
    founding = OFFERS['founding']
    standard = OFFERS['standard']
    founding_setup = 'with no setup fee' if founding['setup_cents'] == 0 else f"with a {PRICING['founding_setup']} one-time setup fee"
    standard_setup = f"plus a {PRICING['standard_setup']} one-time setup fee" if standard['setup_cents'] else 'with no setup fee'
    faq = (f"The first 10 founding members pay {PRICING['founding_trial_price']} for {founding['trial_days']} days "
           f"after activation, then {PRICING['founding_monthly']}/month {founding_setup}, locked as long as they stay. Standard pricing is "
           f"{PRICING['standard_monthly']}/month {standard_setup} and no trial.")
    schema = (f"First 10 founding members: {PRICING['founding_trial_price']} for {founding['trial_days']} days after "
              f"activation, then {PRICING['founding_monthly']}/month, locked as long as they stay, {founding_setup}. Standard: "
              f"{PRICING['standard_monthly']}/month {standard_setup}. No trial.")
    return faq, schema

site = json.loads((R/'content/site.json').read_text())
data = json.loads((R/'content/trades.json').read_text())
trades = data['trades']; bykey = {t['key']: t for t in trades}
env = Environment(loader=FileSystemLoader(str(R/'templates')), autoescape=select_autoescape(['html', 'j2']), keep_trailing_newline=True)
# Price A/B test: variant a = $29/month, variant b = $99/month + $299 setup. Visitors are assigned in the page <head> (?pv=a|b overrides).
env.filters['pvp'] = lambda s: Markup(str(escape(s)).replace('$29/month', "<span class='pv-a'>$29/month</span><span class='pv-b'>$99/month</span>"))
ver = str(int(time.time()))
TRADE_OPTIONS_EXTRA = ['Roofing','HVAC','Plumbing','Electrical','Remodeling / general contractor','Landscaping / lawn care','Painting','Cleaning / janitorial','Pest control','Pool / spa','Flooring / tile','Fencing / decks','Other home service','Other (not a trade)']
HIDDEN = ['mm','lead_event_id','fbp','fbc','ua','utm_source','utm_medium','utm_campaign','utm_content','utm_term','click_id','source_referrer','landing_page','page','headline_variant','price_variant','submitted_at','lead_score']
START = ['email','trade','page','mm','lead_event_id','fbp','fbc','ua','headline_variant','price_variant','utm_source','utm_campaign','utm_content','click_id','landing_page']

def price(d):
    """Mirror of the demo formula in assets/app.js."""
    v = {i['k']: (i['options'][next((n for n,o in enumerate(i['options']) if len(o)>2),0)][1] if 'options' in i else i['value']) for i in d['inputs']}
    role = {i['k']: i['role'] for i in d['inputs']}
    q = next((v[k] for k in v if role[k]=='qty'), 1); prod = lambda r: math.prod([v[k] for k in v if role[k]==r] or [1])
    base = sum(v[k] for k in v if role[k]=='base'); addq = sum(v[k] for k in v if role[k]=='addq'); add = sum(v[k] for k in v if role[k]=='add')
    rate = prod('rate') if any(role[k]=='rate' for k in v) else 0
    p = max(d.get('min',0), (base + q*rate)*prod('mult') + q*addq + add) * prod('post')
    step = 100 if p >= 2000 else 5
    lo, hi = math.floor(p*.92/step+.5)*step, math.floor(p*1.08/step+.5)*step
    return f"${lo:,.0f} – ${hi:,.0f}" + (f"<small>{d['per']}</small>" if d.get('per') else '')

seen=set(); TRADE_OPTIONS=[x for x in [t['form_trade'] for t in trades]+TRADE_OPTIONS_EXTRA if not (x in seen or seen.add(x))]
demos = {t['key']: t['demo'] for t in trades}
meta = {t['key']: {'eyebrow': t['eyebrow'], 'form_trade': t['form_trade'], 'placeholder': t['placeholder']} for t in trades}
demos_json = json.dumps({'demos': demos, 'meta': meta}, ensure_ascii=False).replace('</', '<\\/')


def local_business():
    # Truthful business details only: city/state, no street address published.
    return {"@type": "ProfessionalService", "@id": site['base_url'] + "/#business",
            "name": "Trade Toolsmith LLC", "url": site['base_url'] + "/",
            "logo": site['base_url'] + "/assets/icon-512.png",
            "image": site['base_url'] + "/assets/og.png",
            "telephone": site.get('phone_tel'),
            "founder": {"@type": "Person", "name": "Jacob Levy"},
            "address": {"@type": "PostalAddress", "addressLocality": "Monroe",
                        "addressRegion": "LA", "addressCountry": "US"},
            "areaServed": "US",
            "openingHoursSpecification": {"@type": "OpeningHoursSpecification",
                "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"],
                "opens": "00:00", "closes": "23:59"}}

def jsonld(p, url):
    pricing_faq, pricing_schema = offer_copy()
    faq = [("What does the receptionist do?", "It answers calls, captures the caller's name, callback number, service request, address, urgency and preferred time, and saves the lead to your Lead Board."),
           ("How much does it cost?", pricing_faq),
           ("Does it confirm appointments?", "No. It requests the caller's preferred time. You confirm the appointment when you call back.")]
    return json.dumps({"@context": "https://schema.org", "@graph": [
        {k: v for k, v in {"@type": "Organization", "@id": site['base_url']+"/#org", "name": "Trade Toolsmith", "url": site['base_url']+"/", "logo": site['base_url']+"/assets/icon-512.png", "telephone": site.get('phone_tel') or None, "founder": {"@type": "Person", "name": site.get('founder_name')} if site.get('founder_name') else None}.items() if v is not None},
        local_business(),
        {"@type": "Service", "name": f"AI receptionist for {p.get('plural') or 'trade and home-service businesses'}", "url": url, "provider": {"@id": site['base_url']+"/#org"}, "areaServed": "US",
         "offers": {"@type": "Offer", "price": format_cents(OFFERS['founding']['monthly_cents'])[1:].replace(',', ''), "priceCurrency": "USD", "description": pricing_schema}},
        {"@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faq]}]}).replace('</', '<\\/')

def jsonld_home(url):
    pricing_faq, pricing_schema = offer_copy()
    faq = [("Do I have to change my business phone number?", "No. Your number stays as it is. Setup finds your phone company and gives you a one-tap forwarding code, with a 2-second code to undo it. You can also pick a separate AI business line."),
           ("How much does it cost?", pricing_faq),
           ("Does it confirm appointments?", "No. It requests the caller's preferred time. You confirm the appointment when you call back.")]
    return json.dumps({"@context": "https://schema.org", "@graph": [
        {k: v for k, v in {"@type": "Organization", "@id": site['base_url']+"/#org", "name": "Trade Toolsmith", "url": site['base_url']+"/", "logo": site['base_url']+"/assets/icon-512.png", "telephone": site.get('phone_tel') or None, "founder": {"@type": "Person", "name": site.get('founder_name')} if site.get('founder_name') else None}.items() if v is not None},
        local_business(),
        {"@type": "Service", "name": "AI receptionist for trade and home-service businesses", "url": url, "provider": {"@id": site['base_url']+"/#org"}, "areaServed": "US",
         "offers": {"@type": "Offer", "price": format_cents(OFFERS['founding']['monthly_cents'])[1:].replace(',', ''), "priceCurrency": "USD", "description": pricing_schema}},
        {"@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faq]}]}).replace('</', '<\/')


# Trade pages are the homepage, exactly: same layout, sections, demo, pricing and
# steps. Only the copy below is geared to the trade (title/meta, eyebrow, demo
# caller, pain/example lines, emergency wording, form trade/page values).
# slug: (demo business, caller inquiry, lead job, pain moment, describe, example lead, emergency)
TRADE_COPY = {
 'roofing': ('Acadiana Roofing', 'Water is coming through my ceiling after the storm. Can someone look today?', 'Roof leak', 'a roof is leaking', 'a roof leak', 'Roof leaking after the storm', 'an active roof leak'),
 'hvac': ('Acadiana HVAC', "My AC went out. It's blowing hot air.", 'AC out', 'the AC is dead', 'a dead AC', 'AC blowing hot air', 'no heat or no cooling'),
 'plumbing': ('Acadiana Plumbing', 'Water is pouring from under my kitchen sink. Can someone come today?', 'Burst pipe', 'a pipe is leaking', 'a leak', 'Kitchen sink leaking under the cabinet', 'an active leak'),
 'lawn-care': ('Acadiana Lawn Care', 'My grass is overgrown and I need regular mowing. Can you come this week?', 'Weekly mowing', 'the yard needs cutting before the weekend', 'an overgrown yard', 'Needs weekly mowing', 'a fallen limb blocking the drive'),
 'painting': ('Acadiana Painting', 'I need three bedrooms painted before we move in next month.', 'Interior painting', 'a move-in date is coming', 'a painting job', 'Three bedrooms to paint', 'peeling paint before a closing date'),
 'cleaning': ('Acadiana Cleaning', 'I need a deep clean before family arrives this weekend.', 'Deep clean', 'guests are coming this weekend', 'a deep clean', 'Deep clean before the weekend', 'a move-out clean on a deadline'),
 'electrical': ('Acadiana Electrical', 'Half my house lost power and the breaker keeps tripping.', 'Power out', 'half the house has no power', 'a power problem', 'Breaker keeps tripping', 'sparks, smoke or no power'),
 'pest-control': ('Acadiana Pest Control', 'There are roaches in my kitchen. How soon can you treat it?', 'Roach treatment', 'bugs show up in the kitchen', 'a pest problem', 'Roaches in the kitchen', 'wasps or termites found today'),
 'moving': ('Acadiana Moving', 'We close on our house Friday and need movers that morning.', 'House move', 'closing day is Friday', 'a house move', 'Moving Friday morning', 'a move that cannot slip a day'),
 'handyman': ('Acadiana Handyman', 'I have a list: a leaking faucet, a stuck door and drywall holes.', 'Repair list', 'the repair list keeps growing', 'a repair list', 'Faucet, door and drywall repairs', 'a repair that cannot wait'),
 'flooring': ('Acadiana Flooring', 'We want new floors in the living room before the holidays.', 'New flooring', 'the holidays are coming', 'a flooring job', 'Living room floors to replace', 'water-damaged flooring'),
 'remodeling': ('Acadiana Remodeling', 'We want to redo our kitchen. Can someone come measure this week?', 'Kitchen remodel', 'a remodel is ready to start', 'a remodel', 'Kitchen remodel estimate visit', 'a remodel on a deadline'),
 'appliance-repair': ('Acadiana Appliance Repair', 'My refrigerator stopped cooling and the food is going bad.', 'Fridge not cooling', 'the fridge stops cooling', 'a broken appliance', 'Refrigerator not cooling', 'a fridge or freezer down'),
 'pressure-washing': ('Acadiana Pressure Washing', 'My driveway and siding need washing before we list the house.', 'Driveway and siding wash', 'the house goes on the market', 'a pressure washing job', 'Driveway and siding to wash', 'a listing photo deadline'),
 'tree-service': ('Acadiana Tree Service', 'A big limb fell on my fence. Can someone come today?', 'Fallen limb', 'a limb is down on the fence', 'a fallen limb', 'Limb down on the fence', 'a tree on a roof or blocking the drive'),
 'junk-removal': ('Acadiana Junk Removal', 'I need an old couch and a garage full of junk hauled off.', 'Junk haul-off', 'the garage has to be cleared out', 'a junk haul-off', 'Couch and garage junk to haul', 'a cleanout on a deadline'),
 'garage-door': ('Acadiana Garage Doors', 'My garage door will not open and my car is stuck inside.', 'Garage door stuck', 'the car is trapped in the garage', 'a stuck garage door', 'Garage door will not open', 'a garage door stuck shut'),
 'fencing': ('Acadiana Fencing', 'Storm knocked down part of my fence and my dog keeps getting out.', 'Fence repair', 'the fence is down and the dog is out', 'a fence repair', 'Fence down after the storm', 'a fence down with pets getting out'),
 'pool-service': ('Acadiana Pool Service', 'My pool turned green before a party this weekend.', 'Green pool', 'the pool turns green before a party', 'a green pool', 'Pool turned green', 'a pool pump down before a party'),
 'gutters': ('Acadiana Gutters', 'Water is pouring over my gutters every time it rains.', 'Gutter overflow', 'water pours over the gutters', 'overflowing gutters', 'Gutters overflowing in the rain', 'gutters pulling away from the house'),
 'concrete': ('Acadiana Concrete', 'I need a new driveway poured. Can someone come measure?', 'New driveway', 'a driveway needs pouring', 'a concrete job', 'New driveway to measure', 'cracked concrete that is a trip hazard'),
 'windows': ('Acadiana Windows', 'Two windows are fogged up and one will not close.', 'Window replacement', 'a window will not close', 'a window problem', 'Fogged windows to replace', 'a broken window that will not close'),
}

def _sub(html, old, new, count=1):
    assert old in html, f'homepage copy drifted, missing: {old[:80]}'
    return html.replace(old, new, count)

def trade_page(home_html, t, url):
    """Homepage HTML with only necessary trade copy swapped in."""
    biz, inquiry, lead_job, pain, describe, example, emergency = TRADE_COPY[t['slug']]
    html = home_html
    html = _sub(html, '<title>Trade Toolsmith – Answer More Plumbing and HVAC Calls</title>', f"<title>{escape(t['title'])}</title>")
    html = _sub(html, 'content="Trade Toolsmith\'s AI receptionist answers plumbing and HVAC calls 24/7, captures the job and preferred time, and texts you the lead. Founding shops: $0 for 30 days after you go live."', f'content="{escape(t["desc"])}"')
    html = _sub(html, '<link rel="canonical" href="https://tradetoolsmith.com/">', f'<link rel="canonical" href="{url}">')
    html = _sub(html, '<meta property="og:title" content="Trade Toolsmith – Answer More Plumbing and HVAC Calls">', f'<meta property="og:title" content="{escape(t["title"])}">')
    html = _sub(html, '<meta property="og:url" content="https://tradetoolsmith.com/">', f'<meta property="og:url" content="{url}">')
    import re as _re
    html, n = _re.subn(r'<script type="application/ld\+json">.*?</script>',
                       '<script type="application/ld+json">' + jsonld(t, url) + '</script>', html, count=1)
    assert n == 1, 'homepage jsonld missing'
    html = _sub(html, 'For plumbing, HVAC &amp; trade service owners', escape(t['eyebrow']))
    # Demo caller, geared to the trade; layout and payoff stay homepage-exact.
    html = _sub(html, '<div id="demo-business" class="font-extrabold text-[15px]">Acadiana Plumbing &amp; HVAC</div>',
                f'<div id="demo-business" class="font-extrabold text-[15px]">{escape(biz)}</div>')
    html = _sub(html, 'Thanks for calling Acadiana Plumbing &amp; HVAC. How can we help you today?',
                f'Thanks for calling {escape(biz)}. How can we help you today?')
    html = _sub(html, '<div id="demo-inquiry" class="self-start bg-slate-200 rounded-[18px] rounded-bl-md px-3.5 py-2.5">My AC went out. It\'s blowing hot air.</div>',
                f'<div id="demo-inquiry" class="self-start bg-slate-200 rounded-[18px] rounded-bl-md px-3.5 py-2.5">{escape(inquiry)}</div>')
    html = _sub(html, '<span id="demo-lead-text">Emergency · Mike Daigle · 412 Oak St</span>',
                f'<span id="demo-lead-text">Emergency · Mike Daigle · 412 Oak St · {escape(lead_job)}</span>')
    if t['slug'] in ('plumbing', 'hvac'):
        html = _sub(html, "var selectedTrade='both';", f"var selectedTrade='{t['slug']}';")
        html = _sub(html, f'data-demo-trade="{t["slug"]}" aria-pressed="false"', f'data-demo-trade="{t["slug"]}" aria-pressed="true"')
        html = _sub(html, 'data-demo-trade="both" aria-pressed="true"', 'data-demo-trade="both" aria-pressed="false"')
        html = _sub(html, f'<option value="{t["slug"]}">', f'<option value="{t["slug"]}" selected>')
    else:
        html = _sub(html, "both:{business:'Acadiana Plumbing & HVAC',inquiry:\"My AC went out. It's blowing hot air.\",lead:'Emergency · Mike Daigle · 412 Oak St'}",
                    'both:{business:' + json.dumps(biz) + ',inquiry:' + json.dumps(inquiry) +
                    ",lead:'Emergency · Mike Daigle · 412 Oak St · " + lead_job.replace("'", "\\'") + "'}")
        html = _sub(html, 'data-demo-trade="both" aria-pressed="true">Plumbing + HVAC</button>',
                    f'data-demo-trade="both" aria-pressed="true">{escape(t["chip"])}</button>')
    html = _sub(html, "var display = name || 'Acadiana Plumbing & HVAC';", f"var display = name || {json.dumps(biz)};")
    # Pain, proof and emergency lines: same sections, trade example only.
    html = _sub(html, 'When the AC is dead or a pipe is leaking, nobody leaves a voicemail.',
                f'When {escape(pain)}, nobody leaves a voicemail.')
    if t['slug'] != 'plumbing':
        html = _sub(html, "You're under a sink", "You're on a job")
    html = _sub(html, 'Describe a leak or a dead AC and hear how it answers',
                f'Describe {escape(describe)} and hear how it answers')
    html = _sub(html, 'Kitchen sink leaking under the cabinet', escape(example))
    html = _sub(html, 'For an active leak, no heat or no cooling, it tries to transfer',
                f'For {escape(emergency)}, it tries to transfer')
    # Callback form attribution.
    html = _sub(html, '<input type="hidden" name="trade" value="Plumbing / HVAC">',
                f'<input type="hidden" name="trade" value="{escape(t["form_trade"])}">')
    html = _sub(html, 'value="Callback requested from the homepage for a 30-day AI receptionist trial."',
                f'value="Callback requested from the {escape(t["chip"])} page for a 30-day AI receptionist trial."')
    html = _sub(html, '<input type="hidden" name="page" value="home">',
                f'<input type="hidden" name="page" value="{t["slug"]}">')
    html = _sub(html, "trade:'Plumbing / HVAC'", 'trade:' + json.dumps(t['form_trade']))
    return html

tpl = env.get_template('page.html.j2')
tpl_home = env.get_template('home.html.j2')
pages = [(data['home'], 'index.html', True)] + [(t, f"{t['slug']}.html", False) for t in trades]
for p, fn, is_home in pages:
    dk = p['demo'] if is_home else p['key']
    url = site['base_url'] + '/' + ('' if is_home else fn)
    if is_home:
        html = tpl_home.render(p=p, site=site, url=url, trades=trades, ver=ver, hidden=HIDDEN, start_fields=START, pricing=PRICING,
                          jsonld=jsonld_home(url), trade_options=TRADE_OPTIONS)
    else:
        home_html = tpl_home.render(p=data['home'], site=site, url=site['base_url'] + '/', trades=trades, ver=ver, hidden=HIDDEN, start_fields=START, pricing=PRICING,
                          jsonld=jsonld_home(site['base_url'] + '/'), trade_options=TRADE_OPTIONS)
        html = trade_page(home_html, p, url)
    (R/'site'/fn).write_text(html)
    (R/'site/thanks.html').write_text(env.get_template('thanks.html.j2').render(site=site, ver=ver, pricing=PRICING))
urls = [site['base_url']+'/'] + [f"{site['base_url']}/{t['slug']}.html" for t in trades] + [site['base_url']+'/privacy.html', site['base_url']+'/terms.html']
(R/'site/sitemap.xml').write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + ''.join(f'<url><loc>{u}</loc></url>' for u in urls) + '</urlset>\n')
print('built', len(pages), 'pages')
subprocess.run(['node', 'tools/build-pricing.js'], cwd=R, check=True)
