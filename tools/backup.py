#!/usr/bin/env python3
# Backup for the lead-response system. Writes backups/backup-YYYYMMDD-HHMMSS.json (gitignored — contains PII).
# Restore: python3 tools/backup.py --restore backups/backup-XXX.json
# Verify: python3 tools/backup.py --verify backups/backup-XXX.json
import json, os, sys, datetime, urllib.request

BASE = "https://tradetoolsmith.com/.netlify/functions/client-admin"

def secret():
    p = "/tmp/tt_admin_secret"
    if os.path.exists(p): return open(p).read().strip()
    s = os.environ.get("ADMIN_SECRET")
    if not s: print("need admin secret at /tmp/tt_admin_secret or ADMIN_SECRET env"); sys.exit(1)
    return s

def admin(payload):
    payload["secret"] = secret()
    req = urllib.request.Request(BASE, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(req, timeout=120).read())

if len(sys.argv) > 1 and sys.argv[1] == "--restore":
    data = json.load(open(sys.argv[2]))
    r = admin({"restore": data})
    print("restore:", r)
    sys.exit(0)

if len(sys.argv) > 1 and sys.argv[1] == "--verify":
    d = json.load(open(sys.argv[2]))
    nconvos = sum(len(v) for v in d.get("indexes", {}).values())
    ok = all(d["clients"].get(c, {}).get("business_name") for c in d.get("client_ids", [])) and len(d.get("convos", {})) >= nconvos
    print(f"verify {'PASS' if ok else 'FAIL'}: {len(d.get('client_ids', []))} clients, {nconvos} conversations, file re-readable and complete")
    sys.exit(0 if ok else 1)

data = admin({"backup": True})
os.makedirs("backups", exist_ok=True)
ts = datetime.datetime.utcnow().strftime("%Y%m%d-%H%M%S")
path = f"backups/backup-{ts}.json"
with open(path, "w") as f:
    json.dump(data, f, indent=1)
nconvos = sum(len(v) for v in data.get("indexes", {}).values())
print(f"backup written: {path} ({os.path.getsize(path)} bytes, {len(data.get('client_ids', []))} clients, {nconvos} conversations)")
