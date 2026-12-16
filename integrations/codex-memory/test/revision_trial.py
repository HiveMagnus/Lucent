"""Regression tests. All sessions, lookups and observers disposable."""
import json, sqlite3, sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from field import process,initialize,tag,TTL
from trial_review import summarize
key=b'p'*32
db=sqlite3.connect(':memory:')
initialize(db)
ids={tag(key,'session',str(i))[0]&1:str(i) for i in range(50)}
t=100000000
def event(name,i,arm=1,cwd='/workspace',fact='snapshot-1',**kw):
    e=dict(hook_event_name=name,session_id=ids[arm],cwd=cwd,**kw)
    e.setdefault('prompt','synthetic question')
    if i is not None:e['turn_id']=str(i)
    return process(db,key,e,lambda _:fact,{},t)
def ask(i,**kw):return event('UserPromptSubmit',i,**kw)
def done(i,arm=1):
    event('PostModelRequest',i,arm,token_usage=dict(input_tokens=90,output_tokens=7,cached_input_tokens=30))
    event('Stop',i,arm,last_assistant_message='PRIVATE')
assert not ask(0,arm=0)
done(0,0)
assert ask(1) and ask(2)
done(1)
event('Interrupt',2)
assert ask(3)
done(3)
assert not ask(4)
done(4)
assert ask(5,fact='snapshot-2')
done(5)
assert not ask(6,fact='snapshot-2')
done(6)
assert ask(7,cwd='/other')
done(7)
assert ask(8)
done(8)
assert not ask(9,fact=None)
done(9)
assert ask(10)
event('Stop',10,last_assistant_message='PRIVATE')
assert ask(11)
done(11)
event('SessionStart',None,source='compact')
assert ask(12)
done(12)
t+=TTL
assert ask(13)
done(13)
assert ask(14,cwd=None)
done(14)
assert ask(15)
event('SessionStart',None,source='resume')
done(15)
assert ask(16)
done(16)
assert not ask(17)
event('Interrupt',17)
assert ask(18)
event('PostModelRequest',18,token_usage=None)
done(18)
assert ask(19)
done(19)
assert not ask(20)
done(20)
assert ask(21,agent_id='other') is None
report=summarize(db,0)
assert report['revision_trial']['reused']==4
assert report['stock']['eligible']==1 and report['prefetch']['eligible']==19
for text in ('PRIVATE','snapshot-1','workspace','/other'):
    assert text not in str(list(db.iterdump()))
assert db.execute('pragma foreign_key_check').fetchall()==[]
print('PASS stock, pending race, interruption, scope, packet change, opt-out, no usage, compact, expiry, resume, missing usage, subagent, reporting and privacy')

# Exercise the real boundary parser in CI even on hosts without user namespaces.
from field import classify
for suffix,shape in [('', 'plain'), ('\n','lf'), ('\r\n','crlf')]:
    question='Which version of Magnus does Hive pin?'
    result=classify({'prompt':question+suffix},lambda e:e['prompt'])
    assert result[:3]==(question,'eligible',shape)
for invalid in ('first\nsecond','first\rsecond', 'a'*513, None, {}):
    assert classify({'prompt':invalid},lambda _: 'unexpected')[0] is None
