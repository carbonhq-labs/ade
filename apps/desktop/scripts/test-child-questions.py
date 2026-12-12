# A child's question reaches its parent through the agent inbox (#473).
# Runs the real carbon-serve and the real CLI against a scratch home and the
# fixture harness. Build both first: carbon-serve from src-tauri with
# `--no-default-features --features serve`, and `cargo build` in apps/cli.
import os, json, socket, subprocess, pathlib, tempfile, time, uuid, signal, hashlib, sys
ROOT = pathlib.Path(__file__).resolve().parents[3]
SERVER = ROOT / 'apps/desktop/src-tauri/target/debug/carbon-serve'
CLI = ROOT / 'apps/cli/target/debug/carbon'
home = pathlib.Path(tempfile.mkdtemp(prefix='child-questions-'))
for path in ['bin', 'sessions', 'repo', 'claude/projects/fixture']:
    (home / path).mkdir(parents=True)
subprocess.run(['git', 'init', '-q', str(home / 'repo')], check=True)
subprocess.run(['git', '-C', str(home / 'repo'), '-c', 'user.name=F', '-c', 'user.email=f@example.test', 'commit', '--allow-empty', '-qm', 'fixture'], check=True)
names = ['parent', 'answered', 'early', 'permission', 'sibling', 'restart', 'stopped', 'deleted', 'orphan', 'busy']
ids = {name: str(uuid.uuid4()) for name in names}
children = {'answered', 'early', 'permission', 'sibling', 'restart', 'stopped', 'deleted'}
rows = [dict(sessionId=id, harness='claude_code', cwd=str(home / 'repo'), projectPath=str(home / 'repo'), branch='main', worktreeName=None, title=name, titleLocked=True, model='sonnet', effort='high', permissionMode='plan', fast=False, status='idle', created='2026-12-12T12:00:00Z', modified='2026-12-12T12:00:00Z', archived=False, pinned=False, parentSessionId=ids['parent'] if name in children else None) for (name, id) in ids.items()]
(home / 'sessions/index.json').write_text(json.dumps(rows))
fake = home / 'bin/claude'
fake.write_text(f'#!{sys.executable}\n' + (pathlib.Path(__file__).parent / 'fixtures/task-claude.py').read_text())
fake.chmod(0o755)
env = {**os.environ, 'CARBON_HOME': str(home), 'CARBON_NO_ANALYTICS': '1', 'CLAUDE_CONFIG_DIR': str(home / 'claude'), 'HOME': str(home), 'PATH': str(home / 'bin') + ':' + os.environ['PATH']}
env.pop('CARBON_SESSION_ID', None)
server = None

def wait_for(fn, seconds=12):
    until = time.monotonic() + seconds
    last = None
    while time.monotonic() < until:
        try:
            last = fn()
            if last:
                return last
        except (OSError, ValueError, KeyError):
            pass
        time.sleep(0.05)
    raise AssertionError(f"timed out; last={last}; log={(home / 'server.log').read_text()[-3000:]}")

def request(data):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(10)
        sock.connect(str(home / 'carbon.sock'))
        sock.sendall((json.dumps(data) + '\n').encode())
        buf = b''
        while b'\n' not in buf:
            chunk = sock.recv(65536)
            if not chunk:
                break
            buf += chunk
    return json.loads(buf)

def start():
    global server
    server = subprocess.Popen([str(SERVER), '--port', '0'], env=env, stdout=(home / 'server.log').open('a'), stderr=subprocess.STDOUT, start_new_session=True)
    wait_for(lambda: server.poll() is None and request(dict(v=6, cmd='list_sessions', all=True)).get('status') == 'listed')

def stop():
    global server
    if server and server.poll() is None:
        os.killpg(server.pid, signal.SIGKILL)
        server.wait()
    server = None

def say(name, text):
    out = request(dict(v=6, cmd='send_message', sessionId=ids[name], prompt=text))
    assert out.get('status') == 'sent', out

def received(name):
    p = home / 'received.jsonl'
    rows = [json.loads(line) for line in p.read_text().splitlines()] if p.exists() else []
    return [row['text'] for row in rows if row['id'] == ids[name]]

def notices(child):
    return [text for text in received('parent') if f'({ids[child]}) is blocked on a question' in text]

def notice(child):
    path = home / 'agent-inbox' / f"{hashlib.sha256(f'child-question:{ids[child]}:question-{ids[child]}'.encode()).hexdigest()}.json"
    return json.loads(path.read_text())['summary'] if path.exists() else None

def cli(*args):
    run_env = {**env, 'CARBON_ENDPOINT': str(home / 'carbon.sock')}
    return subprocess.run([str(CLI), *args], env=run_env, text=True, capture_output=True, timeout=30)

def ws(cmd, args):
    js = "const fs=require('fs');const input=JSON.parse(fs.readFileSync(0,'utf8'));const home=input.home;const port=fs.readFileSync(home+'/serve-port','utf8').trim().split(/\\s+/)[0];const token=fs.readFileSync(home+'/serve-token','utf8').trim();const ws=new WebSocket('ws://127.0.0.1:'+port);const timer=setTimeout(()=>{console.error('timeout');process.exit(1)},10000);ws.onopen=()=>ws.send(JSON.stringify({v:1,token}));ws.onmessage=(event)=>{const data=JSON.parse(event.data);if(data.v===1)ws.send(JSON.stringify({id:1,cmd:input.cmd,args:input.args}));if(data.id===1){console.log(JSON.stringify(data));clearTimeout(timer);ws.close()}};"
    result = subprocess.run(['node', '-e', js], input=json.dumps(dict(home=str(home), cmd=cmd, args=args)), text=True, capture_output=True, timeout=15)
    assert result.returncode == 0, result.stderr
    out = json.loads(result.stdout)
    assert 'err' not in out, out
    return out.get('ok')

def listed(child):
    out = cli('session', 'questions', ids[child])
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)['questions']

def answer_from(name, child, answers, claim=True):
    """Answers from inside `name`'s own agent process, as `carbon` run there would."""
    request = dict(v=42, cmd='question', action='answer', sessionId=ids[child], requestId='question-' + ids[child], answers=answers)
    if claim:
        request['fromSessionId'] = ids[name]
    line = json.dumps(request)
    path = home / f'asked-{ids[name]}.jsonl'
    before = len(path.read_text().splitlines()) if path.exists() else 0
    say(name, 'TASK_ASK ' + line)
    return json.loads(wait_for(lambda: path.exists() and len(path.read_text().splitlines()) > before and path.read_text().splitlines()[before]))

try:
    start()

    # An idle parent is told once, and answers from inside its own session.
    say('answered', 'TASK_QUESTION')
    wait_for(lambda: notices('answered'))
    text = notices('answered')[0]
    assert f'[message from the Carbon session "answered" ({ids["answered"]})]\n\nYour child session' in text, text
    assert 'Question 1 [Target]: Which target?' in text and '  - Local: Use local data' in text, text
    assert f'carbon session answer {ids["answered"]} question-{ids["answered"]} --answer 1=' in text, text
    assert f'carbon session questions {ids["answered"]}' in text, text
    cards = listed('answered')
    assert [c['requestId'] for c in cards] == ['question-' + ids['answered']] and cards[0]['questions'][0]['question'] == 'Which target?', cards
    reply = answer_from('parent', 'answered', [dict(question=1, answer='Local')])
    assert reply.get('status') == 'questions' and reply['data']['answered'] == 'question-' + ids['answered'], reply
    wait_for(lambda: not listed('answered'))
    print('PASS an idle parent hears once, reads it with the CLI and answers it from its own session', flush=True)

    # A sibling may not answer; a permission prompt is never routed or answerable.
    say('sibling', 'TASK_QUESTION')
    wait_for(lambda: notices('sibling'))
    refused = answer_from('orphan', 'sibling', [dict(question=1, answer='Local')])
    assert refused.get('status') == 'error' and 'only the session that started this one' in refused['message'], refused
    # Dropping its session ID does not make an agent the user.
    unnamed = answer_from('orphan', 'sibling', [dict(question=1, answer='Local')], claim=False)
    assert unnamed.get('status') == 'error' and 'runs inside a Carbon session' in unnamed['message'], unnamed
    assert listed('sibling')
    # Claiming the parent's ID from outside its process verifies nothing.
    spoofed = request(dict(v=42, cmd='question', action='answer', sessionId=ids['sibling'], requestId='question-' + ids['sibling'], answers=[dict(question=1, answer='Local')], fromSessionId=ids['parent']))
    assert spoofed.get('status') == 'error' and 'not verified' in spoofed['message'], spoofed
    out = cli('session', 'answer', ids['sibling'], 'question-' + ids['sibling'], '--answer', '1=Preview')
    assert out.returncode == 0 and 'Answered.' in out.stdout, (out.stdout, out.stderr)
    wait_for(lambda: not listed('sibling'))
    say('permission', 'TASK_PERMISSION')
    time.sleep(1.5)
    assert not listed('permission')
    assert not [t for t in received('parent') if ids['permission'] in t], received('parent')
    out = cli('session', 'answer', ids['permission'], 'permission-' + ids['permission'], '--answer', '1=yes')
    assert out.returncode != 0 and 'permission prompt' in out.stderr, (out.stdout, out.stderr)
    print('PASS a sibling is refused with or without its ID, a terminal answers, and a permission prompt sends nothing and stays unanswerable', flush=True)

    # Answered in the app while the parent is busy: the queued notice is withdrawn.
    say('parent', 'TASK_HOLD')
    wait_for(lambda: 'TASK_HOLD' in received('parent'))
    say('early', 'TASK_QUESTION')
    wait_for(lambda: (notice('early') or {}).get('state') == 'accepted')
    cli_answer = cli('session', 'answer', ids['early'], 'question-' + ids['early'], '--answer', '1=Local')
    assert cli_answer.returncode == 0, cli_answer.stderr
    assert notice('early')['state'] == 'canceled', notice('early')
    # Stopping a child withdraws the notice for the question that died with its turn.
    say('stopped', 'TASK_QUESTION')
    wait_for(lambda: (notice('stopped') or {}).get('state') == 'accepted')
    assert request(dict(v=10, cmd='stop_session', sessionId=ids['stopped'])).get('status') != 'error'
    wait_for(lambda: notice('stopped')['state'] == 'canceled')
    assert 'closed with its turn' in notice('stopped')['detail'], notice('stopped')
    # Deleting the child withdraws the notice for the question it took with it.
    say('deleted', 'TASK_QUESTION')
    wait_for(lambda: (notice('deleted') or {}).get('state') == 'accepted')
    ws('delete_session', dict(sessionId=ids['deleted']))
    wait_for(lambda: notice('deleted')['state'] == 'canceled')
    assert 'deleted' in notice('deleted')['detail'], notice('deleted')
    (home / f"finish-{ids['parent']}").touch()
    time.sleep(1.5)
    assert not notices('early') and not notices('stopped') and not notices('deleted'), received('parent')
    print('PASS a question answered, stopped or deleted before delivery withdraws its queued notice', flush=True)

    # A restart closes every open question, so a notice still queued is withdrawn, and none is sent twice.
    say('parent', 'TASK_HOLD')
    wait_for(lambda: received('parent').count('TASK_HOLD') == 2)
    say('restart', 'TASK_QUESTION')
    wait_for(lambda: (notice('restart') or {}).get('state') == 'accepted')
    stop()
    start()
    wait_for(lambda: notice('restart')['state'] == 'canceled')
    assert 'restarted' in notice('restart')['detail'], notice('restart')
    time.sleep(1.5)
    assert not notices('restart')
    assert len(notices('answered')) == 1 and len(notices('sibling')) == 1, received('parent')
    assert notice('answered')['state'] == 'submitted', notice('answered')
    print('PASS a restart withdraws queued notices and never repeats a delivered one', flush=True)
finally:
    stop()
