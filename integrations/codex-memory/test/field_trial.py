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
