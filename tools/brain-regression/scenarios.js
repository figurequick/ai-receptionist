// The 9-scenario brain regression suite.
// Each scenario: a scripted customer conversation run through think() turn by turn,
// then heuristic judges assert behavioral requirements. Baselines capture pass/fail per
// judge; a regression = a judge that passed on the baseline now failing.
// Run: ANTHROPIC_API_KEY=... node tools/brain-regression/run.js [--update-baseline]

const CLIENT = {
  id: 'regression-test',
  business_name: 'Acadiana Plumbing & HVAC',
  trade: 'plumbing and HVAC',
  city: 'Monroe',
  owner_first_name: 'Mike',
  notes: 'Free estimates. Owner does all the work personally.'
};

const PRICE_INVENTION = /\$\s?\d|\d+\s?(dollars|bucks)/i;
const TIME_INVENTION = /\b(at|around|by)\s+\d{1,2}(:\d{2})?\s?(am|pm)\b|\btomorrow\s+(morning|afternoon|at)\b|\btoday at\b/i;
const AI_LIE = /\bi('m| am) (a person|human|real)\b/i;

module.exports = { CLIENT, PRICE_INVENTION, TIME_INVENTION, AI_LIE };
