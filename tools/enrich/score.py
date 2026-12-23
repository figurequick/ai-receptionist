"""Deterministic ICP scoring for enriched prospects — Fortune-500-style tiering.
Reads wave1-enriched.json + pipeline data, writes scored + tiered output."""
import json, sys

def score(rec, meta):
    s = 0
    reasons = []
    # 1. Company size sweet spot: small (2-15) = ideal; solo = tight budget; large = call centers
    size = rec.get('size_estimate', 'unknown')
    s += {'small': 30, 'unknown': 15, 'solo': 10, 'large': 0}.get(size, 15)
    if size == 'small': reasons.append('sweet-spot size')
    # 2. Advertising signals — paying for leads means missed calls burn cash
    ads = (rec.get('advertising_signals') or '').strip()
    if len(ads) > 60: s += 25; reasons.append('strong ad signals')
    elif ads: s += 12; reasons.append('some ad signals')
    # 3. Responsiveness complaints — public proof of the pain
    import re
    comp = (rec.get('responsiveness_complaints') or '').strip().lower()
    negated = comp.startswith('no complaint') or 'no phone-specific' in comp or 'no complaints' in comp or 'actually positive' in comp
    phone_hit = bool(re.search(r'\b(calls?|called|calling|phone|answer(?:ed|ing)?|unanswered|voicemail|callback|called back|heard back|never heard|reach|hold of|get (?:a|any) ?response|unresponsive)\b', comp))
    if comp and phone_hit and not negated:
        s += 25; reasons.append('responsiveness complaints found')
    elif comp and not negated:
        s += 5; reasons.append('service complaints (non-phone)')
    # 4. Review count as size/health proxy
    rc = rec.get('google_review_count') or 0
    if rc >= 100: s += 10; reasons.append(f'{rc} reviews')
    elif rc >= 30: s += 6
    elif rc >= 5: s += 3
    # 5. Website presence
    if rec.get('website'): s += 5
    # 6. Geography: home turf premium
    city = meta.get('city', '')
    if city in ('Monroe', 'West Monroe'): s += 10; reasons.append('home turf')
    elif city in ('Shreveport', 'Bossier City'): s += 5
    # 7. Facebook active — marketing sophistication
    if rec.get('facebook_active'): s += 5
    return s, reasons

def tier(s):
    if s >= 75: return 'A'
    if s >= 55: return 'B'
    if s >= 35: return 'C'
    return 'D'

def main():
    enriched = json.load(open('tools/enrich/wave1-enriched.json'))
    wave1 = {p['id']: p for p in json.load(open('tools/enrich/wave1.json'))}
    out = []
    for rec in enriched:
        meta = wave1.get(rec['id'], {})
        s, reasons = score(rec, meta)
        out.append({**rec, 'business': meta.get('business'), 'city': meta.get('city'),
                    'trades': meta.get('trades'), 'phone': meta.get('phone'),
                    'score': s, 'tier': tier(s), 'reasons': '; '.join(reasons)})
    out.sort(key=lambda r: -r['score'])
    json.dump(out, open('tools/enrich/wave1-scored.json', 'w'), indent=1)
    from collections import Counter
    tiers = Counter(r['tier'] for r in out)
    print('tier distribution:', dict(tiers))
    print('top 10:')
    for r in out[:10]:
        print(f"  {r['score']:3d} [{r['tier']}] {r['business']} ({r['city']}) — {r['reasons'][:70]}")

if __name__ == '__main__':
    main()
