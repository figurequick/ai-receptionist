import json, os, re, urllib.request
SPEC = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'docs', 'ai-receptionist', 'AI_RECEPTIONIST_MVP_SPEC.md')).read()
first_line = re.search(r'\*\*First line:\*\* "(.+?)"\n', SPEC).group(1)
prompt_block = SPEC.split('**Prompt:**', 1)[1].split('**Confirmation text', 1)[0]
prompt = '\n'.join(l[2:] if l.startswith('> ') else ('' if l.strip() == '>' else l) for l in prompt_block.strip().splitlines()).strip()
KEY = os.environ['RETELL_API_KEY']
def post(path, body):
    req = urllib.request.Request('https://api.retellai.com' + path, data=json.dumps(body).encode(),
        headers={'Authorization': 'Bearer ' + KEY, 'Content-Type': 'application/json'}, method='POST')
    try:
        return json.load(urllib.request.urlopen(req, timeout=30))
    except urllib.error.HTTPError as e:
        raise SystemExit(f'{path} {e.code} {e.read().decode()[:800]}')
llm_body = {
    'start_speaker': 'agent',
    'begin_message': first_line,
    'general_prompt': prompt,
    'model_config': {'type': 'cascading', 'primary': {'model': 'claude-4.5-haiku'}, 'temperature': 0},
    'default_dynamic_variables': {'business_name': 'our team', 'trade': 'home service', 'city': 'the area'},
    'general_tools': [
        {'type': 'end_call', 'name': 'end_call', 'description': 'End the call after the closing line, or for sales calls, robocalls and wrong numbers.'},
        {'type': 'transfer_call', 'name': 'transfer_to_owner',
         'description': 'Transfer the caller to the business owner. Use only for the emergencies listed in the instructions.',
         'transfer_destination': {'type': 'predefined', 'number': '+13185158267'},
         'transfer_option': {'type': 'cold_transfer', 'cold_transfer_mode': 'sip_refer'},
         'speak_during_execution': False},
    ],
}
json.dump(llm_body, open('llm_config.json', 'w'), indent=2)
llm = post('/create-retell-llm', llm_body)
analysis = [
    {'type': 'string', 'name': 'caller_name', 'description': "The caller's name, or empty if not given."},
    {'type': 'string', 'name': 'job_description', 'description': 'Short description of the problem or job the caller needs done.'},
    {'type': 'string', 'name': 'service_address', 'description': 'The service address as confirmed by the caller, including unit number. Empty if not given.'},
    {'type': 'enum', 'name': 'urgency', 'description': 'emergency = gas, carbon monoxide, fire/smoke/sparking, active flooding or burst pipe, sewage in the home, no heat in freezing weather, no power with medical equipment. urgent = needs service today or tomorrow. routine = everything else.', 'choices': ['emergency', 'urgent', 'routine']},
    {'type': 'string', 'name': 'callback_time', 'description': 'Best time to call the caller back, or empty.'},
    {'type': 'boolean', 'name': 'text_consent', 'description': 'True ONLY if the assistant read the text-consent question and the caller clearly answered yes. False for no, unclear, maybe, or if the question was not asked.'},
    {'type': 'boolean', 'name': 'is_spam', 'description': 'True for sales calls, robocalls, wrong numbers, or calls with no real service request.'},
]
agent_body = {
    'response_engine': {'type': 'retell-llm', 'llm_id': llm['llm_id']},
    'agent_name': 'Trade Toolsmith AI Receptionist (MVP)',
    'voice_id': 'cartesia-Cleo',
    'language': 'en-US',
    'webhook_url': 'https://tradetoolsmith.com/.netlify/functions/retell-webhook',
    'webhook_events': ['call_analyzed'],
    'post_call_analysis_data': analysis,
    'end_call_after_silence_ms': 20000,
    'max_call_duration_ms': 600000,
}
json.dump(agent_body, open('agent_config.json', 'w'), indent=2)
agent = post('/create-agent', agent_body)
json.dump({'llm_id': llm['llm_id'], 'agent_id': agent['agent_id']}, open('ids.json', 'w'), indent=2)
print('llm', llm['llm_id'], 'agent', agent['agent_id'])
print('first line:', first_line)
print('prompt chars:', len(prompt), '| starts:', prompt[:60], '| ends:', prompt[-60:])
