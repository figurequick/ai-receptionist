# Provisions the demo line end-to-end once Twilio + Anthropic keys exist.
# Usage: TWILIO_ACCOUNT_SID=.. TWILIO_AUTH_TOKEN=.. ADMIN_SECRET=.. python3 tools/provision-demo.py
import os, json, urllib.request, urllib.error, base64, sys

SID=os.environ["TWILIO_ACCOUNT_SID"];TOK=os.environ["TWILIO_AUTH_TOKEN"]
AUTH=base64.b64encode(f"{SID}:{TOK}".encode()).decode()
SITE="https://tradetoolsmith.com"

def twilio(method,path,data=None):
    body=None
    if data: body=urllib.parse.urlencode(data).encode()
    req=urllib.request.Request(f"https://api.twilio.com/2010-04-01/Accounts/{SID}/{path}",data=body,method=method,
        headers={"Authorization":"Basic "+AUTH,"Content-Type":"application/x-www-form-urlencoded"})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e:
        try: return json.load(e)
        except: return {"err":e.code}
import urllib.parse

# 1. find or buy a toll-free number
nums=twilio("GET","IncomingPhoneNumbers.json")
mine=[n for n in (nums.get("incoming_phone_numbers") or [])]
if mine:
    num=mine[0];print("using existing number:",num["phone_number"])
else:
    avail=twilio("GET","AvailablePhoneNumbers/US/TollFree.json?PageSize=1")
    cand=(avail.get("available_phone_numbers") or [])
    if not cand: print("no tollfree available");sys.exit(1)
    bought=twilio("POST","IncomingPhoneNumbers.json",{"PhoneNumber":cand[0]["phone_number"]})
    if "sid" not in bought: print("buy failed",bought);sys.exit(1)
    num=bought;print("bought:",num["phone_number"])

# 2. wire webhooks
upd=twilio("POST",f"IncomingPhoneNumbers/{num['sid']}.json",{
    "VoiceUrl":SITE+"/.netlify/functions/twilio-voice",
    "VoiceMethod":"POST",
    "SmsUrl":SITE+"/.netlify/functions/twilio-sms",
    "SmsMethod":"POST",
})
print("webhooks set:",not upd.get("error_code"),str(upd)[:120])

# 3. seed demo client via admin function
secret=os.environ["ADMIN_SECRET"]
client={
  "id":"demo-ridgeline",
  "business_name":"Ridgeline Roofing",
  "trade":"roofing",
  "city":"Lafayette",
  "twilio_number":num["phone_number"],
  "owner_email":"jacob@tradetoolsmith.com",
  "owner_first_name":"Marcus",
  "notes":"Free roof inspections and estimates. Marcus, the owner, does every inspection personally. 12 years in business. Handles repairs, replacements, storm damage and insurance claims.",
  "voice_greeting":"Hi, thanks for calling Ridgeline Roofing! Marcus is on a roof right now — hang tight and we'll text you back in just a few seconds."
}
req=urllib.request.Request(SITE+"/.netlify/functions/client-admin",
    data=json.dumps({"secret":secret,"client":client}).encode(),
    headers={"Content-Type":"application/json"},method="POST")
try:
    r=json.load(urllib.request.urlopen(req))
    print("demo client:",r)
except urllib.error.HTTPError as e:
    print("admin error:",e.read().decode()[:200])

print("DONE. Demo number:",num["phone_number"])
