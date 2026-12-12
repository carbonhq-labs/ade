"""Live check of the permission ceiling against a scratch carbon-serve.

Build both binaries first:
  (cd src-tauri && cargo build --no-default-features --features serve --bin carbon-serve)
  (cd ../cli && cargo build)
then run `python3 scripts/test-permission-ceiling.py` from apps/desktop.

Each agent is ceiling-claude.py, which runs `RUN <tag> <command>` prompts as its own
descendant, so the server reads a real agent tree off the kernel.
"""
import os, json, socket, subprocess, pathlib, tempfile, time, uuid, signal, sys, shutil
# A second server, `far`, stands in for another machine: the ceiling has to cross the forward.

ROOT = pathlib.Path(__file__).resolve().parents[3]
SERVER = ROOT / 'apps/desktop/src-tauri/target/debug/carbon-serve'
CLI = ROOT / 'apps/cli/target/debug/carbon'
home = pathlib.Path(tempfile.mkdtemp(prefix='ceiling-'))
repo = home / 'repo'
for path in [home / 'bin', home / 'sessions', repo]:
    path.mkdir()
subprocess.run(['git', 'init', '-q', '-b', 'main', str(repo)], check=True)
subprocess.run(['git', '-C', str(repo), '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-qm', 'fixture'], check=True)

modes = dict(plan='plan', auto='auto', child='plan', target_auto='auto', target_bypass='bypassPermissions', ungated='auto')
ids = {name: str(uuid.uuid4()) for name in modes}
parents = dict(child=ids['auto'])
rows = [dict(sessionId=ids[name], harness='claude_code', cwd=str(repo), projectPath=str(repo), branch='main', worktreeName=None,
             title=name, titleLocked=True, model='sonnet', effort='high', permissionMode=mode, fast=False, status='idle',
             created='2026-12-12T12:00:00Z', modified='2026-12-12T12:00:00Z', archived=False, pinned=False,
             parentSessionId=parents.get(name)) for name, mode in modes.items()]
# pi records `auto` and runs it with no gate at all.
next(row for row in rows if row['title'] == 'ungated')['harness'] = 'pi'
(home / 'sessions/index.json').write_text(json.dumps(rows))

draft = dict(id=str(uuid.uuid4()), prompt='freer than plan', projectPath=str(repo), harness='claude_code', model='sonnet', effort='high',
             permissionMode='bypassPermissions', fast=False, useWorktree=True, created='2026-12-12T12:00:00Z')
(home / 'drafts.json').write_text(json.dumps([draft]))

fake = home / 'bin/claude'
fake.write_text(f'#!{sys.executable}\n' + (pathlib.Path(__file__).parent / 'fixtures/ceiling-claude.py').read_text())
fake.chmod(0o755)
shutil.copy(CLI, home / 'bin/carbon')
env = {**os.environ, 'CARBON_HOME': str(home), 'CARBON_NO_ANALYTICS': '1', 'CLAUDE_CONFIG_DIR': str(home / 'claude'), 'HOME': str(home),
       'PATH': str(home / 'bin') + ':' + os.environ['PATH']}
for leaked in ['CARBON_SESSION_ID', 'CARBON_ENDPOINT']:
    env.pop(leaked, None)

far = home / 'far'
(far / 'sessions').mkdir(parents=True)
far_id = str(uuid.uuid4())
(far / 'sessions/index.json').write_text(json.dumps([{**rows[0], 'sessionId': far_id, 'title': 'far', 'permissionMode': 'auto', 'parentSessionId': None}]))
far_env = {**env, 'CARBON_HOME': str(far)}
with socket.socket() as probe:
    probe.bind(('127.0.0.1', 0))
    far_port = probe.getsockname()[1]


def wait_for(fn, seconds=30):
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


def request(data, at=home):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(30)
        sock.connect(str(at / 'carbon.sock'))
        sock.sendall((json.dumps(data) + '\n').encode())
        buf = b''
        while b'\n' not in buf:
            chunk = sock.recv(65536)
            if not chunk:
                break
            buf += chunk
    return json.loads(buf)


def lines(name):
    p = home / name
    return [json.loads(line) for line in p.read_text().splitlines()] if p.exists() else []


def run(session, command):
    """Has the agent of `session` run `command`, and answers what it printed."""
    tag = uuid.uuid4().hex
    sent = request(dict(v=6, cmd='send_message', sessionId=ids[session], prompt=f'RUN {tag} {command}'))
    assert sent.get('status') != 'error', sent
    return wait_for(lambda: next((r for r in lines('ran.jsonl') if r['tag'] == tag), None))


def refused(record, *words):
    assert record['code'] != 0, record
    for word in words:
        assert word in record['err'], (word, record)


def allowed(record):
    assert record['code'] == 0, record


def index():
    return {row['sessionId']: row for row in json.loads((home / 'sessions/index.json').read_text())}


server = subprocess.Popen([str(SERVER), '--port', '0'], env=env, stdout=(home / 'server.log').open('a'), stderr=subprocess.STDOUT, start_new_session=True)
far_server = subprocess.Popen([str(SERVER), '--port', str(far_port)], env=far_env, stdout=(far / 'server.log').open('a'), stderr=subprocess.STDOUT, start_new_session=True)
try:
    wait_for(lambda: server.poll() is None and request(dict(v=6, cmd='list_sessions', all=True)).get('status') == 'listed')
    wait_for(lambda: far_server.poll() is None and request(dict(v=6, cmd='list_sessions', all=True), far).get('status') == 'listed')
    subprocess.run([str(CLI), 'machine', 'add', '--token-file', str(far / 'serve-token'), 'far', f'ws://127.0.0.1:{far_port}'],
                   env={**env, 'CARBON_ENDPOINT': str(home / 'carbon.sock')}, check=True, capture_output=True)

    # A plan session can start nothing freer, however it names itself.
    refused(run('plan', 'carbon session new "x" --permission-mode bypassPermissions'), 'broader than plan')
    refused(run('plan', f'env -u CARBON_SESSION_ID carbon session new "x" --permission-mode auto --project {repo}'), 'broader than plan')
    refused(run('plan', f'CARBON_SESSION_ID={ids["target_bypass"]} carbon session new "x" --permission-mode auto'), 'but this command runs under session')
    # A faked parent would buy the parent exception on the child's sends, so it is refused outright.
    refused(run('auto', f'CARBON_SESSION_ID={ids["target_bypass"]} carbon session new "x" --permission-mode manual --base main'), 'but this command runs under session')
    refused(run('plan', f'carbon session send {ids["target_auto"]} hello'), 'runs in auto', "this session's plan")
    refused(run('plan', f'env -u CARBON_SESSION_ID carbon session send {ids["target_auto"]} hello'), 'runs in auto')
    refused(run('plan', f'carbon draft start {draft["id"]}'), 'runs in bypassPermissions')
    assert any(d['id'] == draft['id'] for d in json.loads((home / 'drafts.json').read_text())), 'a refused start keeps the draft'
    refused(run('plan', 'carbon automation new "x" --schedule "daily 09:00" --permission-mode auto'), 'would run in auto')

    # An auto session narrows a child, and cannot reach a bypass one.
    before = set(index())
    allowed(run('auto', 'carbon session new "review" --permission-mode plan --base main --hidden'))
    created = [row for id, row in index().items() if id not in before]
    assert len(created) == 1 and created[0]['permissionMode'] == 'plan', created
    spawned = wait_for(lambda: next((s for s in lines('spawns.jsonl') if s['id'] == created[0]['sessionId']), None))
    assert spawned['args'][spawned['args'].index('--permission-mode') + 1] == 'plan', spawned
    refused(run('auto', f'carbon session send {ids["target_bypass"]} hello'), 'runs in bypassPermissions')
    refused(run('auto', f'carbon session send {ids["ungated"]} hello'), 'runs in bypassPermissions', "this session's auto")

    # A narrowed child still reports to its own parent, and to nobody freer.
    allowed(run('child', f'carbon session send {ids["auto"]} report'))
    wait_for(lambda: any(r['id'] == ids['auto'] and 'report' in r['text'] for r in lines('received.jsonl')))
    refused(run('child', f'carbon session send {ids["target_auto"]} hello'), 'runs in auto')

    # Across machines: a send is judged here against the far row, a create there against the carried ceiling.
    refused(run('plan', f'carbon --machine far session send {far_id} hello'), 'runs in auto', "this session's plan")
    refused(run('plan', f'carbon session send {far_id} hello'), 'runs in auto')
    refused(run('plan', f'carbon --machine far session new "x" --permission-mode auto --base main --project {repo}'), 'broader than plan')
    refused(run('plan', f'env -u CARBON_SESSION_ID carbon --machine far session new "x" --permission-mode auto --base main --project {repo}'), 'broader than plan')
    allowed(run('auto', f'carbon --machine far session new "far review" --permission-mode plan --base main --project {repo}'))
    far_rows = json.loads((far / 'sessions/index.json').read_text())
    assert any(r['title'] == 'far review' and r['permissionMode'] == 'plan' for r in far_rows), far_rows
    allowed(run('auto', f'carbon session send {far_id} hello'))

    # A terminal keeps today's behaviour.
    made = request(dict(v=43, cmd='create_session', prompt='from a terminal', projectPath=str(repo), base='main', permissionMode='bypassPermissions'))
    assert made.get('status') == 'created' and made['session']['sessionId'] in index(), made
    assert index()[made['session']['sessionId']]['permissionMode'] == 'bypassPermissions'
    assert request(dict(v=6, cmd='send_message', sessionId=ids['target_bypass'], prompt='from a terminal')).get('status') == 'sent'
    print('permission ceiling: all checks passed')
finally:
    for running in [server, far_server]:
        if running.poll() is None:
            os.killpg(running.pid, signal.SIGKILL)
            running.wait()
    if os.environ.get('KEEP'):
        print(home)
    else:
        shutil.rmtree(home, ignore_errors=True)
