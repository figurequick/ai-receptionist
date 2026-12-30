const { isDeepStrictEqual } = require('node:util');
const { getJson, putJson } = require('../lib/store');
const { send } = require('../lib/mail');
const { CHECK_FROM } = require('../lib/demo-check');
const llmConfig = require('../../retell/llm_config.json');
const agentConfig = require('../../retell/agent_config.json');
const { fetchWithTimeout } = require('../lib/http');
const { writeHeartbeat } = require('../lib/heartbeat');

const DEMO = process.env.TT_DEMO_NUMBER;
const EXPECTED_VOICE_URL = (process.env.SITE_URL || 'https://tradetoolsmith.com') + '/.netlify/functions/twilio-voice';
const OWNER_ALERT_EMAIL = process.env.OWNER_ALERT_EMAIL || 'pro.flowify@gmail.com';
const FIVE_MINUTES = 5 * 60 * 1000;

function result(body) {
  return { statusCode: 200, body: JSON.stringify(body) };
}

async function twilioRequest(path, options = {}) {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!accountSid || !authToken) throw new Error('Twilio credentials are not configured');

  const authorization = 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64');
  const response = await fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/${path}`, {
    method: options.method || 'GET',
    headers: Object.assign({ Authorization: authorization }, options.headers || {}),
    ...(options.body === undefined ? {} : { body: options.body })
  }, 8000);
  if (!response.ok) throw new Error(`Twilio API request failed (${response.status})`);
  return response.json();
}

async function notifyFailure(reasons) {
  try {
    const result = await send({
      to: OWNER_ALERT_EMAIL,
      subject: 'Demo line check FAILED',
      text: `Demo line check failed:\n\n${reasons.map(reason => `- ${reason}`).join('\n')}\n\nCall (318) 515-8267 to confirm`
    });
    return result && (result.ok === true || result.skipped === true);
  } catch (error) {
    console.error('demo line check failure email failed', error && error.message);
    return false;
  }
}

async function finish(key, state, timestamp, reasons) {
  const notified = !reasons.length || await notifyFailure(reasons);
  if (!notified) {
    const pending = Object.assign({}, state);
    delete pending.done;
    await putJson(key, pending);
    return result({ done: false, failed: true, retry: true, reasons });
  }

  const completed = Object.assign({}, state, {
    done: true,
    completed_at: new Date(timestamp).toISOString()
  });
  await putJson(key, completed);
  return result({ done: true, failed: reasons.length > 0, reasons });
}

async function verifyAgentPin(webhookRecord) {
  const reasons = [];
  const version = process.env.RETELL_AGENT_VERSION;
  if (!/^\d+$/.test(version || '')) {
    reasons.push('RETELL_AGENT_VERSION is not set, so calls use the unlocked latest agent version.');
    return reasons;
  }

  const apiKey = process.env.RETELL_API_KEY;
  const agentId = process.env.RETELL_AGENT_ID;
  if (!apiKey || !agentId) {
    reasons.push('RETELL_API_KEY or RETELL_AGENT_ID is not configured, so the live agent pin could not be verified.');
    return reasons;
  }

  const headers = { Authorization: `Bearer ${apiKey}` };
  const getRetellJson = async path => {
    const response = await fetchWithTimeout(`https://api.retellai.com${path}`, { headers }, 8000);
    return { response, data: response.ok ? await response.json() : null };
  };
  const addFetchFailure = error => {
    reasons.push(`Could not verify the Retell agent pin: ${error && error.message ? error.message : String(error)}`);
  };

  let agent = null;
  try {
    const { response, data } = await getRetellJson(
      `/get-agent/${encodeURIComponent(agentId)}?version=${encodeURIComponent(version)}`
    );
    if (!response.ok || !data) {
      reasons.push(`Retell agent version ${version} could not be fetched (HTTP ${response.status}).`);
    } else {
      agent = data;
    }
  } catch (error) {
    addFetchFailure(error);
  }

  if (agent) {
    if (agent.is_published !== true) {
      reasons.push(`Retell agent version ${version} is not published.`);
    }
    if (agent.voice_id !== agentConfig.voice_id) {
      reasons.push('Retell agent voice differs from retell/agent_config.json.');
    }

    const responseEngine = agent.response_engine || {};
    const llmId = responseEngine.llm_id;
    if (llmId !== agentConfig.response_engine.llm_id) {
      reasons.push('Retell agent LLM ID differs from retell/agent_config.json.');
    }

    const liveKeywords = agent.boosted_keywords == null ? [] : agent.boosted_keywords;
    const repoKeywords = agentConfig.boosted_keywords == null ? [] : agentConfig.boosted_keywords;
    if (!isDeepStrictEqual(liveKeywords, repoKeywords)) {
      reasons.push('Retell agent keywords differ from retell/agent_config.json.');
    }

    if (llmId) {
      let llm = null;
      const llmVersion = responseEngine.version;
      try {
        const { response, data } = await getRetellJson(
          `/get-retell-llm/${encodeURIComponent(llmId)}?version=${encodeURIComponent(llmVersion)}`
        );
        if (!response.ok || !data) {
          reasons.push(`Retell LLM version ${llmVersion} could not be fetched (HTTP ${response.status}).`);
        } else {
          llm = data;
        }
      } catch (error) {
        addFetchFailure(error);
      }

      if (llm) {
        if (llm.is_published !== true) {
          reasons.push(`Retell LLM version ${llmVersion} is not published.`);
        }
        if (llm.general_prompt !== llmConfig.general_prompt) {
          reasons.push('Live AI prompt differs from retell/llm_config.json.');
        }
        if (llm.begin_message !== llmConfig.begin_message) {
          reasons.push('Live AI begin message differs from retell/llm_config.json.');
        }
        const liveModel = llm.model_config && llm.model_config.primary && llm.model_config.primary.model;
        const repoModel = llmConfig.model_config.primary.model;
        if (liveModel !== repoModel) {
          reasons.push('Live AI model differs from retell/llm_config.json.');
        }
        const toolNames = tools => tools.map(tool => tool && tool.name).sort();
        const liveTools = Array.isArray(llm.general_tools) ? llm.general_tools : [];
        const repoTools = Array.isArray(llmConfig.general_tools) ? llmConfig.general_tools : [];
        if (!isDeepStrictEqual(toolNames(liveTools), toolNames(repoTools))) {
          reasons.push('Live AI tools differ from retell/llm_config.json.');
        }
        for (const repoTool of repoTools) {
          const liveTool = liveTools.find(tool => tool && tool.name === repoTool.name);
          if (liveTool && !Object.keys(repoTool).every(key => isDeepStrictEqual(liveTool[key], repoTool[key]))) {
            reasons.push(`Live AI tool "${repoTool.name}" settings differ from retell/llm_config.json.`);
          }
        }
      }
    }
  }

  if (webhookRecord && webhookRecord.call_id) {
    try {
      const { response, data } = await getRetellJson(
        `/v2/get-call/${encodeURIComponent(webhookRecord.call_id)}`
      );
      if (!response.ok || !data) {
        reasons.push(`Retell demo check call ${webhookRecord.call_id} could not be fetched (HTTP ${response.status}).`);
      } else if (data.agent_version !== Number(version)) {
        reasons.push(`Demo check call ran on Retell agent version ${data.agent_version}, expected ${version}.`);
      }
    } catch (error) {
      addFetchFailure(error);
    }
  }

  return reasons;
}

async function verify(today, placedAt) {
  const reasons = [];

  try {
    const data = await twilioRequest(`IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(DEMO)}`);
    const number = (data.incoming_phone_numbers || []).find(entry => entry.phone_number === DEMO);
    if (!number) {
      reasons.push(`Twilio number ${DEMO} was not found.`);
    } else {
      if (number.voice_url !== EXPECTED_VOICE_URL) {
        reasons.push(`Twilio voice URL is ${number.voice_url || '(empty)'}, expected ${EXPECTED_VOICE_URL}.`);
      }
      if (number.voice_method !== 'POST') {
        reasons.push(`Twilio voice method is ${number.voice_method || '(empty)'}, expected POST.`);
      }
    }
  } catch (error) {
    reasons.push(`Could not verify Twilio number configuration: ${error.message}`);
  }

  let inboundCalls = [];
  try {
    const query = new URLSearchParams({
      To: DEMO,
      From: CHECK_FROM,
      'StartTime>': today
    });
    const data = await twilioRequest(`Calls.json?${query}`);
    inboundCalls = (data.calls || []).filter(call =>
      call.direction === 'inbound' &&
      call.from === CHECK_FROM &&
      call.to === DEMO &&
      Date.parse(call.start_time) >= placedAt - 60000
    );
    if (!inboundCalls.length) {
      reasons.push(`No inbound call from ${CHECK_FROM} to ${DEMO} was found for ${today}.`);
    }
  } catch (error) {
    reasons.push(`Could not verify the demo call log: ${error.message}`);
  }

  if (inboundCalls.length) {
    let sipChildFound = false;
    const childErrors = [];
    for (const inbound of inboundCalls) {
      if (!inbound.sid) continue;
      try {
        const query = new URLSearchParams({ ParentCallSid: inbound.sid });
        const data = await twilioRequest(`Calls.json?${query}`);
        if ((data.calls || []).some(call =>
          typeof call.to === 'string' &&
          call.to.toLowerCase().startsWith('sip:') &&
          call.to.toLowerCase().includes('sip.retellai.com') &&
          call.status === 'completed' &&
          Number(call.duration) >= 10
        )) {
          sipChildFound = true;
          break;
        }
      } catch (error) {
        childErrors.push(`Could not verify child calls for inbound call ${inbound.sid}: ${error.message}`);
      }
    }
    if (!sipChildFound) {
      if (childErrors.length) reasons.push(...childErrors);
      else reasons.push('No completed SIP child call to sip.retellai.com lasting at least 10 seconds was found.');
    }
  }

  const webhookRecord = await getJson(`demo-line-check-call/${today}`, null);
  if (!webhookRecord) {
    reasons.push('The Retell webhook record for the demo check call is missing.');
  } else {
    if (!(Date.parse(webhookRecord.at) >= placedAt)) {
      reasons.push('The Retell webhook record predates the demo check call or has an invalid timestamp.');
    }
    if (webhookRecord.greeting_ok !== true) {
      reasons.push('The demo call transcript did not include "virtual assistant".');
    }
  }

  reasons.push(...await verifyAgentPin(webhookRecord));
  return reasons;
}

async function run(now = Date.now()) {
  try { await writeHeartbeat('demo-line-check', now instanceof Date ? now : Number(now)); } catch (e) {}
  const timestamp = now instanceof Date ? now.getTime() : Number(now);
  const nowIso = new Date(timestamp).toISOString();
  const today = nowIso.slice(0, 10);
  const utcDay = new Date(timestamp).getUTCDay();
  if (utcDay === 0 || utcDay === 6) return result({ done: true, skipped: true, weekend: true });
  const key = `demo-line-check/${today}`;
  let state = await getJson(key, null);

  if (state && state.done) return result({ done: true, skipped: true });

  if (!state) {
    let call;
    try {
      if (!DEMO) throw new Error('TT_DEMO_NUMBER is not configured');
      call = await twilioRequest('Calls.json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          To: DEMO,
          From: CHECK_FROM,
          Twiml: '<Response><Pause length="20"/></Response>'
        })
      });
      if (!call.sid) throw new Error('Twilio did not return a call SID');
    } catch (error) {
      const reason = `Could not place the demo line test call: ${error.message}`;
      return finish(key, { placed_at: nowIso, call_sid: null, failure: reason }, timestamp, [reason]);
    }

    state = { call_sid: call.sid, placed_at: nowIso };
    await putJson(key, state);
    return result({ placed: true, call_sid: call.sid });
  }

  const placedAt = Date.parse(state.placed_at || '');
  if (Number.isFinite(placedAt) && timestamp - placedAt < FIVE_MINUTES) {
    return result({ waiting: true, call_sid: state.call_sid || null });
  }

  const reasons = [];
  if (state.failure) reasons.push(state.failure);
  if (!state.call_sid || !Number.isFinite(placedAt)) {
    reasons.push('The stored demo call state is missing its call SID or placement time.');
  }
  reasons.push(...await verify(today, placedAt));
  return finish(key, state, timestamp, reasons);
}

exports.handler = async () => run();
exports.run = run;
exports.verifyAgentPin = verifyAgentPin;
