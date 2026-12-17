"""Builds site/index.html and one page per trade from content/*.json + templates/. Run: python3 tools/build.py"""
import json, math, time, pathlib
from jinja2 import Environment, FileSystemLoader, select_autoescape
from markupsafe import Markup, escape
R = pathlib.Path(__file__).resolve().parent.parent
site = json.loads((R/'content/site.json').read_text())
data = json.loads((R/'content/trades.json').read_text())
trades = data['trades']; bykey = {t['key']: t for t in trades}
env = Environment(loader=FileSystemLoader(str(R/'templates')), autoescape=select_autoescape(['html', 'j2']))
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

def jsonld(p, url):
    faq = [("Can you build a tool for any need?", "Yes. Every tool is custom, so if something in your business is slow, repetitive or getting missed, describe it and we'll plan a tool for it. If a tool isn't the right fix, we'll say so in the free plan and you pay nothing."),
           ("What can you build?", "Web-based tools that run in a browser on any phone or computer: instant quote calculators, job costing and margin trackers, intake and booking forms with automatic replies, crew schedule boards, customer status pages, and replacements for spreadsheets."),
           ("How much does it cost?", "The first 10 shops pay $197 per month, locked in as long as they stay. Standard price after the first 10 is $297 per month. There is no setup fee; 400 call minutes are included each month, with extra minutes at $0.35 each after we tell you before any overage is billed."),
           ("What if it doesn't help?", "You pay nothing until the system books your first real job. If it doesn't book you a job within 60 days of going live, you owe nothing.")]
    return json.dumps({"@context": "https://schema.org", "@graph": [
        {k: v for k, v in {"@type": "Organization", "@id": site['base_url']+"/#org", "name": "Trade Toolsmith", "url": site['base_url']+"/", "logo": site['base_url']+"/assets/icon-512.png", "telephone": site.get('phone_tel') or None, "founder": {"@type": "Person", "name": site.get('founder_name')} if site.get('founder_name') else None}.items() if v is not None},
        {"@type": "Service", "name": f"Custom software tools for {p.get('plural') or 'trade and home-service businesses'}", "url": url, "provider": {"@id": site['base_url']+"/#org"}, "areaServed": "US",
         "offers": {"@type": "Offer", "price": "197", "priceCurrency": "USD", "description": "Per month, no setup fee, 400 call minutes included"}},
        {"@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faq]}]}).replace('</', '<\\/')

def jsonld_home(url):
    faq = [("Do I have to change my business phone number?", "No. Your number stays exactly as it is. We set up conditional forwarding so that only calls you don't answer get picked up by the system."),
           ("What if it doesn't book me anything?", "You pay nothing until the system books your first real job. If it doesn't book you a job within 60 days of going live, you owe nothing."),
           ("How much does it cost?", "The first 10 shops pay $197 per month, locked in as long as they stay. Standard price after the first 10 is $297 per month. There is no setup fee; 400 call minutes are included each month, with extra minutes at $0.35 each after we tell you before any overage is billed."),
           ("How is this different from an answering service?", "It answers in under a minute every time, qualifies the job, books directly into your calendar, and costs one monthly rate.")]
    return json.dumps({"@context": "https://schema.org", "@graph": [
        {k: v for k, v in {"@type": "Organization", "@id": site['base_url']+"/#org", "name": "Trade Toolsmith", "url": site['base_url']+"/", "logo": site['base_url']+"/assets/icon-512.png", "telephone": site.get('phone_tel') or None, "founder": {"@type": "Person", "name": site.get('founder_name')} if site.get('founder_name') else None}.items() if v is not None},
        {"@type": "Service", "name": "Lead response system for trade and home-service businesses", "url": url, "provider": {"@id": site['base_url']+"/#org"}, "areaServed": "US",
         "offers": {"@type": "Offer", "price": "197", "priceCurrency": "USD", "description": "Per month, no setup fee, 400 call minutes included"}},
        {"@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faq]}]}).replace('</', '<\/')

tpl = env.get_template('page.html.j2')
tpl_home = env.get_template('home.html.j2')
pages = [(data['home'], 'index.html', True)] + [(t, f"{t['slug']}.html", False) for t in trades]
for p, fn, is_home in pages:
    dk = p['demo'] if is_home else p['key']
    url = site['base_url'] + '/' + ('' if is_home else fn)
    if is_home:
        html = tpl_home.render(p=p, site=site, url=url, trades=trades, ver=ver, hidden=HIDDEN, start_fields=START,
                          jsonld=jsonld_home(url), trade_options=TRADE_OPTIONS)
    else:
        html = tpl.render(p=p, site=site, url=url, is_home=is_home, trades=trades, ver=ver, hidden=HIDDEN, start_fields=START,
                      demo={'key': dk, 'd': demos[dk], 'out': price(demos[dk])}, demos_json=demos_json, jsonld=jsonld(p, url),
                      trade_options=TRADE_OPTIONS, placeholder=(bykey[dk]['placeholder'] if not is_home else ""))
    (R/'site'/fn).write_text(html)
(R/'site/thanks.html').write_text(env.get_template('thanks.html.j2').render(site=site, ver=ver))
urls = [site['base_url']+'/'] + [f"{site['base_url']}/{t['slug']}.html" for t in trades] + [site['base_url']+'/privacy.html', site['base_url']+'/terms.html']
(R/'site/sitemap.xml').write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + ''.join(f'<url><loc>{u}</loc></url>' for u in urls) + '</urlset>\n')
print('built', len(pages), 'pages')
