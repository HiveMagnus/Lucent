"""End-to-end synthetic events, both cohorts and hostile input, with no model calls."""
import concurrent.futures
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))
from build_hook import build
from build_field import build as wrap
from field import tag
from end_field import restore

with tempfile.TemporaryDirectory() as base:
    root=Path(base)/'pilot'
    build(root)
    wrap(root)
    folder=root/'field'
    report=folder/'report.py'
    spec=json.loads((folder/'hooks.json').read_text())['hooks']
    key=(folder/'key').read_bytes()
    secret='PRIVACYCANARY'
    db=sqlite3.connect(folder/'data/metrics.db')
    db.row_factory=sqlite3.Row

    def send(name,sid,tid,**kw):
        event=dict(hook_event_name=name,session_id=sid,turn_id=tid,cwd=secret,
                   transcript_path=secret,model=secret,**kw)
        p=subprocess.run(['/bin/sh','-c',spec[name][0]['hooks'][0]['command']],
                         input=json.dumps(event).encode(),capture_output=True,timeout=4,check=True)
        assert not p.stderr and secret.encode() not in p.stdout
        return p.stdout

    def submit(sid,tid,q='Which version handles persistent memory storage in Hive?'):
        return send('UserPromptSubmit',sid,tid,prompt=q+' '+secret)

    def last():
        return db.execute('select * from turns order by id desc limit 1').fetchone()

    def cli(*args):
        return subprocess.check_output([sys.executable,'-I',str(report),*args])

    ids={}
    for n in range(100):
        sid=secret+str(n)
        ids[tag(key,'session',sid)[0]&1]=sid
    assert len(ids)==2
    for arm,sid in ids.items():
        for tid in ('one','two'):
            out=submit(sid,tid)
            assert (b'1.18.0' in out) if arm else not out
            assert last()['arm']==arm and last()['eligible']==1
            for request in ('a','a','b'):
                send('PostModelRequest',sid,tid,request_id=request,error=secret,
                     token_usage=dict(input_tokens=100,output_tokens=20,cached_input_tokens=40))
            send('Stop',sid,tid,last_assistant_message=secret+(' 1.18.0' if tid=='one' else ' 1.17.0'))
            r=last()
            assert r['pin']==(tid=='one') and r['attempts']==2 and r['input']==200
            assert r['cached']==80 and r['output']==40 and r['ms']>0
            assert all(r[k] is None for k in ('pending','expected','started'))
    cli('rate','correct')
    assert last()['rating']==1
    cli('rate','clear')
    assert last()['rating'] is None
    assert not submit(ids[1],'t3','Fix the parser')
    send('PostModelRequest',ids[1],'t3',token_usage=None)
    send('Interrupt',ids[1],'t3')
    assert last()['state']==2 and last()['missing']==1
    submit(ids[1],'t4')
    send('Stop',ids[1],'t4',last_assistant_message='1.18.0 or 1.17.0')
    assert last()['pin'] is None
    assert not send('UserPromptSubmit',ids[1],'t5',prompt=secret,agent_id='agent')
    assert not submit(ids[1],'t6',secret*10000)
    assert last()['eligible']==0
    with db:
        db.execute('UPDATE turns SET day=0')
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        assert all(ex.map(lambda i:submit(ids[1],'p'+str(i)),range(12)))
    assert db.execute('select count(*) from turns').fetchone()[0]==12
    assert b'12/12' in cli()
    # A brief competing writer must not lose a treatment. A sustained
    # writer or reader must still fail closed within the real hook budget.
    hook=spec['UserPromptSubmit'][0]['hooks'][0]
    assert hook['timeout']==3
    def locked_submit(tid):
        event=dict(hook_event_name='UserPromptSubmit',session_id=ids[1],
                   turn_id=tid,cwd='/fixture',prompt='Which version of Magnus does Hive pin?')
        return subprocess.run(['/bin/sh','-c',hook['command']],input=json.dumps(event).encode(),
                              capture_output=True,check=True,timeout=hook['timeout']).stdout
    with concurrent.futures.ThreadPoolExecutor(1) as pool:
        db.execute('BEGIN IMMEDIATE')
        short=pool.submit(locked_submit,'brief')
        time.sleep(.45)
        db.rollback()
        assert short.result()
    for kind in ('BEGIN IMMEDIATE','BEGIN'):
        db.execute(kind)
        before=db.execute('select count(*) from turns').fetchone()[0]
        try:
            assert not locked_submit('blocked')
        finally:
            db.rollback()
        assert db.execute('select count(*) from turns').fetchone()[0]==before
    with db:
        db.execute('''CREATE TRIGGER refuse_diagnostic BEFORE UPDATE OF emitted ON diagnoses
                      BEGIN SELECT RAISE(ABORT, 'synthetic diagnostic failure'); END''')
    assert not locked_submit('diagnostic')
    assert db.execute('select count(*) from turns').fetchone()[0]==before
    with db:
        db.execute('DROP TRIGGER refuse_diagnostic')
    assert locked_submit('diagnostic')
    db.close()
    for path in (folder/'data').iterdir():
        assert secret.encode() not in path.read_bytes()
    reader=root/'reader.py'
    original=reader.read_bytes()
    reader.write_bytes(original+b'\nprint(1)')
    assert not submit(ids[1],'bad')
    reader.write_bytes(original)
    (folder/'field.py').write_bytes(b'print(1)')
    assert not submit(ids[1],'bad2')
    active=Path(base)/"hooks.json"
    shutil.copyfile(folder/"hooks.json",active)
    restore(root,active)
    assert active.read_bytes()==(root/"hooks.json").read_bytes() and not (folder/"key").exists()
    print('PASS assignment, controls, eligibility, retries, usage, scoring, interruptions, ratings, privacy, retention, concurrency and hash guards')

# Desktop appends a newline to single-line text. Metadata must never
# participate in selection or be copied to the telemetry store.
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)/'trial'
    build(root)
    wrap(root)
    folder=root/'field'
    key=(folder/'key').read_bytes()
    sid=next(str(i) for i in range(128) if tag(key,'session',str(i))[0]&1)
    spec=json.loads((folder/'hooks.json').read_text())['hooks']
    db=sqlite3.connect(folder/'data/metrics.db')
    question='Which version of Magnus does Hive pin?'
    def invoke(name,i,**values):
        body=dict(hook_event_name=name,session_id=sid,turn_id=str(i),
                  cwd='/example',transcript_path='/PRIVATE_CANARY',**values)
        command=spec[name][0]['hooks'][0]['command']
        out=subprocess.run(['/bin/sh','-c',command],input=json.dumps(body).encode(),
                           capture_output=True,check=True,timeout=4).stdout
        return json.loads(out)['hookSpecificOutput']['additionalContext'] if out else None
    def prompt(i,q,**metadata):
        return invoke('UserPromptSubmit',i,prompt=q,**metadata)
    baseline=prompt(1,question,source='exec')
    assert baseline and 'magnus' in baseline
    assert prompt(2,question+'\n',originator='Codex Desktop',permission_mode='default')==baseline
    assert prompt(3,'\t'+question+'\r\n',source='vscode')==baseline
    for i,q in enumerate([question+'\nPRIVATE_CANARY',{'text':question},
                          [question],None,'<metadata>'+question+'</metadata>',
                          question+' '*512,'\r\n','\u200b'+question],4):
        assert not prompt(i,q,client='PRIVATE_CANARY')
    proof=prompt(12,question+' Include the retrieval receipt if supplied.\n')
    token=proof.split('Retrieval receipt: ')[1]
    assert token.startswith('LCR-')
    invoke('Stop',12,last_assistant_message='PRIVATE_CANARY '+token)
    rows=db.execute('select client,shape,reason,attempted,emitted,echoed,latency_us from diagnoses order by turn').fetchall()
    assert rows[0][:5]==('cli','plain','eligible',1,1)
    assert rows[1][:5]==('desktop','lf','eligible',1,1)
    assert rows[2][:2]==('unknown','crlf')
    assert all(row[4]==0 for row in rows[3:-1])
    assert rows[-1][5]==1 and all(row[6]>0 for row in rows)
    command=spec['UserPromptSubmit'][0]['hooks'][0]['command']
    assert not subprocess.check_output(['/bin/sh','-c',command],input=b'{')
    assert db.execute('select category,n from hook_errors').fetchall()==[('input',1)]
    db.close()
    raw=(folder/'data/metrics.db').read_bytes()
    assert all(x.encode() not in raw for x in ('PRIVATE_CANARY',question,token))
print('PASS CLI and Desktop framing, malformed inputs, telemetry, receipt echo and privacy')
