# LAUNCH STABILIZATION MODE — READ FIRST, EVERY SESSION

**Effective 2026-12-14, by order of the owner (Jacob Levy), Trade Toolsmith is in launch
stabilization mode. These rules override any conflicting instruction except a direct,
explicit, same-session order from Jacob himself.**

## Production baseline

- Production branch: `master`
- Recorded production commit at stabilization start: `c9f014e2fd74ca9816d3ea01441a3e844e1de4e4`
- Deploys are MANUAL only (`netlify deploy --prod`) — git pushes do not deploy.
- **Do not deploy without explicit authorization from Jacob in the current session.**

## The rules

**RULE 1: NO NEW FEATURES.** Do not build new functionality unless absolutely necessary to
repair a launch-critical workflow. No website redesigns. No unrelated refactoring. Do not
change working systems unnecessarily.

**RULE 2: WORK ON ONE GATE AT A TIME**, in this order:

1. **Gate 1: Production stability** — deployed branch/commit identified, baseline, existing tests run, critical failures identified.
2. **Gate 2: Missed-call text-back** — incoming calls, missed-call detection, automatic SMS, incoming replies, AI responses, lead creation.
3. **Gate 3: AI and lead dashboard** — conversation memory, qualification, business notifications, dashboard accuracy, human takeover.
4. **Gate 4: Sales funnel** — demo, signup, founder notification, prospect follow-up, onboarding.
5. **Gate 5: Final certification** — controlled end-to-end tests, critical security controls, no unresolved launch blockers, GO/NO-GO report.

**RULE 3: LIMIT WORK IN PROGRESS.** One launch-critical defect at a time. For each:
reproduce it → identify root cause → fix it → test it → confirm no regression → document
completion → then move to the next.

**RULE 4: KEEP REPORTING SIMPLE.** After each gate report only: Gate / Status (PASS/FAIL/BLOCKED) /
What was tested / What was fixed / Evidence / Remaining blocker / Next action. No excessive
documentation. Maintain one file: `LAUNCH_READINESS.md` — the five-gate checklist, test
evidence, outstanding blockers, final launch decision.

**RULE 5: STOP UNNECESSARY WORK.** If a feature works, leave it alone. If an issue is
cosmetic and does not affect customer trust, functionality, security, or conversion, defer it.
If a feature is not necessary for initial launch, do not expand it.

**RULE 6: NO PREMATURE LAUNCH.** Do not declare launch-ready until all five gates pass.
Never claim unexecuted tests passed. Use authorized test numbers and staging environments.
No unapproved production changes.

## AI receptionist (Retell) lock

- Every call is pinned to the published Retell agent version in Netlify env `RETELL_AGENT_VERSION`. Published versions cannot be edited. Never edit the live agent in the Retell dashboard.
- To change the AI: create a draft (`create-agent-version`), edit only the draft, run `node tools/ai-receptionist/conversation-sim.js --version N --runs 3` (must pass 100%), place a full live scripted call, then `publish-agent-version`, update `retell/llm_config.json` and `retell/agent_config.json` to match exactly, set `RETELL_AGENT_VERSION=N`, and deploy. Jacob must authorize the publish.
- The daily demo-line check emails "Demo line check FAILED" if the pinned version is unpublished or missing, or if its prompt, model, tools, voice or keywords differ from the repo, or if the check call ran on another version.

**Every change must solve a documented problem and include a verification test.**

*The objective is a stable, working product — not a larger product.*
