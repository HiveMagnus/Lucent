"""Test installation in a temporary home without Codex authentication or model calls."""
import os,sys,subprocess,tempfile,json,sqlite3
from pathlib import Path
if not __debug__:raise SystemExit('Run verification without -O')
here=Path(__file__).resolve().parent
sys.path.insert(0,str(here/'tools'))
from field import tag
for test in ('revision_trial','field_trial','public_hook'):
    subprocess.run([sys.executable,'-ISB',here/'test'/(test+'.py')],check=True)
with tempfile.TemporaryDirectory(prefix='test trial ') as d:
    def run(action,ok=True):
        p=subprocess.run([sys.executable,'-ISB',here/'trial.py',action],env={'HOME':d,'CODEX_HOME':d,'PATH':'/usr/bin:/bin'},capture_output=True)
        if ok and p.returncode:raise RuntimeError(p.stderr.decode())
        assert (p.returncode==0)==ok
    run('stage')
    run('stage',False)
    active=Path(d,'hooks.json')
    active.write_text('{}')
    run('enable',False)
    assert active.read_text()=='{}'
    active.unlink()
    run('enable')
    root=Path(d,'lucent-revision-trial')
    key=(root/'field/key').read_bytes()
    hooks=json.loads(active.read_text())['hooks']
    assert len(hooks)==5
    def send(name,i,**kw):
        payload=dict(session_id=sid,turn_id=str(i),hook_event_name=name,cwd='/demo',**kw)
        return subprocess.check_output(['/bin/sh','-c',hooks[name][0]['hooks'][0]['command']],input=json.dumps(payload).encode(),timeout=4)
    for arm in (0,1):
        sid=next(str(i)for i in range(256) if tag(key,'session',str(i))[0]&1==arm)
        for i in range(3):
            if i==2:send('SessionStart',i,source='compact')
            out=send('UserPromptSubmit',i,prompt='Which package versions do Lucent and HiveMem list in their manifests?')
            if arm and i!=1:assert b'0.5.0' in out and b'1.18.0' in out
            else:assert not out
            send('PostModelRequest',i,token_usage=dict(input_tokens=100,cached_input_tokens=20,output_tokens=8))
            send('Stop',i,last_assistant_message='0.5.0 and 1.18.0')
    with sqlite3.connect(root/'field/data/metrics.db')as db:
        assert db.execute('select count(*),sum(confirmed),sum(mode=2) from delivery').fetchone()==(6,2,1)
    run('report')
    run('disable')
    assert not active.exists()
    assert not send('UserPromptSubmit',4,prompt='Which Lucent version?')
    assert not Path(d,'config.toml').exists()
print('PASS candidate install, overwrite refusal, stock, reuse, compaction, report, disable and trust isolation')
