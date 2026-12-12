import sys, os, json, pathlib, subprocess
# A stand-in agent for test-permission-ceiling.py. A prompt `RUN <tag> <command>`
# runs the command as this process's own descendant, as an agent's Bash tool would,
# so the server's kernel check sees a real agent tree.
args = sys.argv[1:]
if '--version' in args:
    print('2.1.322')
    sys.exit()
if 'mcp' in args:
    print('{"mcpServers":{}}')
    sys.exit()

def option(name, default=None):
    return args[args.index(name) + 1] if name in args else default
id = option('--session-id', option('--resume', 'probe'))
home = pathlib.Path(os.environ['CARBON_HOME'])
with (home / 'spawns.jsonl').open('a') as file:
    file.write(json.dumps(dict(id=id, args=args)) + '\n')

def emit(v):
    print(json.dumps(v), flush=True)

for line in sys.stdin:
    try:
        data = json.loads(line)
    except json.JSONDecodeError:
        continue
    if data['type'] == 'control_request':
        emit(dict(type='control_response', response=dict(subtype='success', request_id=data['request_id'], response={})))
        continue
    if data['type'] != 'user':
        continue
    content = data['message']['content']
    text = content if isinstance(content, str) else ''.join(block.get('text', '') for block in content if isinstance(block, dict))
    with (home / 'received.jsonl').open('a') as file:
        file.write(json.dumps(dict(id=id, text=text)) + '\n')
    emit(dict(type='system', subtype='init', session_id=id, cwd=os.getcwd(), tools=[], mcp_servers=[], model='sonnet', permissionMode='default', slash_commands=[], claude_code_version='2.1.322', agents=[], fast_mode_state='off'))
    if text.startswith('RUN '):
        _, tag, command = text.split(' ', 2)
        ran = subprocess.run(command, shell=True, capture_output=True, text=True)
        with (home / 'ran.jsonl').open('a') as file:
            file.write(json.dumps(dict(tag=tag, code=ran.returncode, out=ran.stdout, err=ran.stderr)) + '\n')
    emit(dict(type='result', subtype='success', session_id=id, is_error=False, result='done', duration_ms=1, duration_api_ms=1, num_turns=1, total_cost_usd=0, modelUsage={}, usage=dict(input_tokens=0, output_tokens=0, cache_read_input_tokens=0, cache_creation_input_tokens=0)))
