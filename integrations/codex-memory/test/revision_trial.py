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

# Acceptance checks are deliberate interventions. They cannot contribute
# sessions, grades, costs or latency to the comparison of ordinary submissions.
from field import PROBE, DAY
from public_extension import extend
from unittest.mock import patch
baseline = summarize(db, 0)
probes = [str(i) for i in range(100, 300) if tag(key, 'session', str(i))[0] & 1]
assert len(probes) >= 3

def check_probe(sid, tid, arm, reply):
    envelope = dict(session_id=sid, turn_id=tid, cwd='/fixture')
    def deliver(name, **values):
        return process(db, key, dict(envelope, hook_event_name=name, **values), lambda _: 'reviewed', {}, t)
    answer = deliver('UserPromptSubmit', prompt=PROBE)
    assert bool(answer) == bool(arm)
    marker = answer.split('Retrieval receipt: ')[-1] if answer else None
    # The real launcher records emission after writing stdout.
    db.execute('UPDATE diagnoses SET emitted=? WHERE turn=(SELECT max(id) FROM turns)', (arm,))
    db.commit()
    deliver('PostModelRequest', token_usage=dict(input_tokens=50000,cached_input_tokens=2,output_tokens=7))
    deliver('Stop', last_assistant_message=reply(marker))
    return marker

first = check_probe(probes[0], 'probe', 1, lambda m: 'Measured ' + m + '.')
second = check_probe(probes[1], 'probe', 1, lambda m: first)
third = check_probe(probes[2], 'probe', 1, lambda m: m + '1')
check_probe(ids[0], 'probe', 0, lambda m: first)
after = summarize(db, 0)
for group in ('stock', 'prefetch', 'revision_trial', 'decision'):
    assert after[group] == baseline[group], group
assert len({first, second, third}) == 3
assert after['diagnostic_probes'] == {'stock': 1, 'prefetch': 3, 'emitted': 3, 'echoed': 1}
assert not any(value in str(list(db.iterdump())) for value in (first, second, third, PROBE))
t += 30 * DAY * 1000
ask(90)
assert db.execute('SELECT count(*) FROM diagnoses WHERE probe=1').fetchone()[0] == 0
assert db.execute('PRAGMA foreign_key_check').fetchall() == []

# Only extension facts expire at the seven-day deadline. The base snapshot
# cannot be replaced by an expired or disabled extension.
facts = {'lucent': ('Lucent', 'example', 'package.json', '0.5.0', '2026-12-13')}
lookup = extend(lambda e: 'base' if e.get('prompt') == 'fixture' else None, facts, 7 * DAY)
request = dict(hook_event_name='UserPromptSubmit', prompt='Which Lucent version?')
with patch('public_extension.time.time', return_value=7 * DAY - 1):
    assert 'Lucent manifest 0.5.0' in lookup(request)
with patch('public_extension.time.time', return_value=7 * DAY):
    assert lookup(request) is None
    assert lookup(dict(request, prompt='fixture')) == 'base'
print('PASS diagnostic isolation, session-bound receipts, exact echoes, 30-day expiry and seven-day scope')
