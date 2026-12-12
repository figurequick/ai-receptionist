# Meta ads structure (built 2026-12-10/11, all PAUSED — Jacob activates)

## Campaigns
| Campaign | ID | Budget | Purpose |
|---|---|---|---|
| TT – Leads – Never miss (v2) | 120248920480050108 | $30/day | Cold prospecting |
| TT – Retargeting – warm visitors | 120248922510660108 | $5/day | Retargeting site visitors |

## Cold ad set: 120248920488360108
US, 25-65, interests HVAC/home improvement/construction/plumbing, advantage audience on,
optimization OFFSITE_CONVERSIONS → Lead event on pixel 1443347537882599.

| Ad | ID | Image hash | Landing |
|---|---|---|---|
| missed call pain | 120248925549290108 | e8268a86d3cb3b4f68439b9098cf9e54 | /?utm_campaign=tt-cold-v2 (default hero) |
| the math | 120248925585270108 | 5525d1e74750e602affec2a179da7ead | &mm=math |
| flat rate vs answering | 120248925612230108 | 7a78367909a31516a99f4c731f0a3526 | &mm=answering |

## Retargeting ad set: 120248922510780108
Custom audience: TT – All website visitors 180d (120248922509320108, 1000+ people).

| Ad | ID | Image hash | Landing |
|---|---|---|---|
| guarantee | 120248925628690108 | 64193d6ab2a0c90d0023924292b9e296 | &mm=guarantee |
| watch it work | 120248925640980108 | e8268a86d3cb3b4f68439b9098cf9e54 | &mm=demo |

## Message-match angles (templates/home.html.j2)
mm = math | guarantee | demo | night | answering. Swaps #h1a/#h1b/.hero .lead on load,
persisted into lead attribution as hidden field `mm`.

## Creative pipeline
Images: tools/ads/*.html rendered to 1080x1080 PNGs via headless chrome
(`--screenshot --window-size=1080,1080`), uploaded to act_1812365770184379/adimages.
Founder video: becomes lead creative when delivered — upload via advideos, then new
creative with video_data, placed as additional ad in the cold ad set (do NOT pause existing).

## A/B structure
3-level: creative-level in ad set (Meta auto-optimizes), on-page headline test (tt_hv),
price test (tt_pv). Attribution captured per lead: utm_content carries the ad slug.

## Known gaps
- FB-page-engager custom audience: API rejects rule format (error 2654). Not blocking.
- Ad review: ads enter review when the campaign is activated; they join delivery as they clear.

## Video creative (added 2026-12-11)
catch-video.mp4 (53s, 1080x1350 vertical, source tools/ads/catch-video.html — timeline-driven HTML animation
recorded via playwright, re-record after any edit). Meta video id 988241504103844 (v2, scroll-fix; supersedes 2367991143999814).
| Ad | ID | Where |
|---|---|---|
| TT cold 4 - catch video | 120248932189800108 | cold adset, mm=demo |
| TT RT 3 - catch video | 120248932191160108 | RT adset, mm=demo |

## Founder video ad (added 2026-12-11)
founder-ad.mp4 (46s, 1080x1350, source edit in session: clips IMG_0005 base take + captionless catch-video b-roll 23.66-32.34 + endcard freeze).
Meta video id 2356484558468634 (v3, RESHOOT take IMG_0017 — proper lighting, full convo arc; supersedes all).
| Ad | ID | Where |
|---|---|---|
| TT cold 5 - founder video | 120248933111990108 | cold adset, mm=guarantee |
| TT RT 4 - founder video | 120248933112690108 | RT adset, mm=guarantee |
Edit notes: single continuous take for authenticity, biggest pause tightened, graded (highlight compression + skin warmth), loudnorm -14 LUFS, 2-3 word burned captions, b-roll proof cutaway while voice continues.

## v3 founder-ad campaign build (2026-12-12)

New produced creative package (karaoke captions, cold-open demo-first structure, music bed, notification SFX, end card):
- Meta video 1197273886053113 — 63s variant A (self-frame hook "WHEN YOU CAN'T ANSWER, THIS HAPPENS INSTEAD")
- Meta video 1721377629608681 — 63s variant B (competitor hook "YOUR COMPETITOR ANSWERED THIS CALL")
- Meta video 1156689423738986 — 28.8s cutdown
- Cover image hash 53e85921748fe468a1edd0b253f13117 — custom thumbnail (founder-ad-cover.jpg) used on all video ads

New ads (all ACTIVE at ad level; campaigns still PAUSED — Jacob activates):
- Cold adset: 120248945096790108 (63s hookA, mm=guarantee), 120248945096990108 (63s hookB, mm=guarantee), 120248945097230108 (30s cutdown, mm=demo)
- RT adset: 120248945097600108 (30s cutdown), 120248945098010108 (63s full)
- Hook A/B: variants A and B in same cold adset — Meta allocates to winner. utm_content=founder63a/founder63b/founder30/rt30/rt63.
- All prior ads (v1/v2 statics, old founder/catch videos) remain individually PAUSED: activation of either campaign runs ONLY the v3 creative. To add static-image variety later, unpause selectively.

Structural changes:
- Cold adset now EXCLUDES the RT audience (TT – All website visitors 180d) so cold budget never buys warm impressions.
- Copy rewritten: cold primary text mirrors the video script verbatim-narrative (consistency between ad copy and video); RT copy is deferral/guarantee-led for warm objections.
- Both adsets: OUTCOME_LEADS, OFFSITE_CONVERSIONS, pixel 1443347537882599, Lead event. Advantage+ audience on.

Known remaining item: video-viewer engagement custom audience (25%+, 30d) cannot be created via API on this app version (error 1870049 — legacy format also rejected). Create manually in Ads Manager > Audiences > Video engagement if a video-engager retargeting pool is wanted; audience then slots into the RT adset custom_audiences list.

Activation sequence (Jacob): 1) flip cold campaign ACTIVE, 2) flip RT campaign ACTIVE once the visitor audience has fresh traffic (it needs recent pixel fires to deliver), 3) watch frequency on RT — cap mentally at ~4/wk; if higher, trim budget.
