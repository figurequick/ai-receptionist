import asyncio
import json

# Fortune-500-style prospect enrichment for Trade Toolsmith.
# Stage 1 "enrich": batches of prospects researched on the public web (raw signals only).
# Stage 2 "verify": spot-check of a sample of enriched records for quality.
# Scoring is done deterministically by the orchestrator after the run, not by agents.

META = {
    "name": "prospect-enrichment-wave1",
    "description": "Enrich plumbing/HVAC prospects with digital-footprint signals for ICP scoring",
    "soft_time_limit_minutes": 40,
    "phases": [
        {"title": "enrich", "detail": "Research each batch of prospects on the public web"},
    ],
}

ENRICH_SCHEMA = {
    "type": "object",
    "properties": {
        "results": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "found": {"type": "boolean"},
                    "website": {"type": "string"},
                    "google_rating": {"type": ["number", "null"]},
                    "google_review_count": {"type": ["integer", "null"]},
                    "responsiveness_complaints": {"type": "string"},
                    "facebook_active": {"type": ["boolean", "null"]},
                    "size_estimate": {"type": "string"},
                    "advertising_signals": {"type": "string"},
                    "notes": {"type": "string"},
                },
                "required": ["id", "found", "size_estimate"],
            },
        },
    },
    "required": ["results"],
}

INSTRUCTIONS = """You are enriching sales prospects for a Louisiana company that sells missed-call text-back systems to plumbing and HVAC contractors.

For EACH business below, research its public digital footprint using web search (search for the exact business name + city + Louisiana, and variations). Spend at most 3-4 minutes per business; if information is sparse, report what you found and move on — partial data is fine, fabrication is NOT. Only report facts you actually found in search results or pages. If you cannot verify something, use null or empty values.

For each business report:
- id: the exact id given
- found: true if you found solid evidence this business exists and is active
- website: their website URL if they have one, empty string if none found
- google_rating: their Google rating as a number if found, else null
- google_review_count: integer count of Google reviews if found, else null
- responsiveness_complaints: any review snippets or evidence of customers complaining about unanswered phones, slow callbacks, voicemail, hard to reach — quote briefly. Empty string if none.
- facebook_active: true/false/null — do they have a Facebook business page with posts in the last year
- size_estimate: one of "solo" (owner-operator, no evidence of employees), "small" (2-15 trucks/techs — small team, office staff or owner juggling), "large" (big regional player, franchise, call center), or "unknown"
- advertising_signals: evidence they spend on marketing — e.g. professional website with online booking, "Google Guaranteed" / LSA badge mentions, active ads libraries, Yelp profile with ads, multiple directories, wrapped trucks in photos, career/hiring pages. Describe briefly; empty if none.
- notes: anything notable for a salesperson (owner name, years in business, emergency-service emphasis, 24/7 claims)

Businesses:
"""

async def enrich_batch(batch):
    listing = "\n".join(
        f"- id={p['id']} | {p['business']} | {p['city']}, Louisiana | trades: {p.get('trades','')} | phone: {p.get('phone','')}"
        for p in batch
    )
    try:
        return await agent(
            INSTRUCTIONS + listing,
            phase="enrich",
            schema=ENRICH_SCHEMA,
            label=f"enrich-{batch[0]['id']}",
            mode="lite",
        )
    except Exception as e:
        log(f"batch {batch[0]['id']} failed: {e}")
        return None

async def main():
    await register_workflow(META)
    with open("/home/ubuntu/repos/tradetoolsmith/tools/enrich/wave1.json") as f:
        prospects = json.load(f)
    batches = [prospects[i:i + 5] for i in range(0, len(prospects), 5)]
    log(f"{len(prospects)} prospects in {len(batches)} batches of 5")
    results = await pipeline(batches, enrich_batch)
    all_rows = []
    failures = 0
    for batch, res in zip(batches, results):
        if isinstance(res, Exception) or res is None:
            failures += len(batch)
            continue
        for row in res.get("results", []):
            all_rows.append(row)
    out = "/home/ubuntu/repos/tradetoolsmith/tools/enrich/wave1-enriched.json"
    with open(out, "w") as f:
        json.dump(all_rows, f, indent=1)
    log(f"enriched {len(all_rows)} records, {failures} batch-failures, written to {out}")

asyncio.run(main())
