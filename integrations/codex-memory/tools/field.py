"""Local numeric telemetry. No transcript, text, tool arguments, or model names."""
import hashlib
import hmac
import json
import os
import re
import sqlite3
import sys
import time

DAY = 86400
EVENTS = ("UserPromptSubmit", "PostModelRequest", "Stop", "Interrupt", "SessionStart")


def tag(key, *parts):
    return hmac.digest(key, b"\0".join(p.encode() for p in parts), "sha256")[:16]


def initialize(db):
    db.executescript("""
    CREATE TABLE turns(
      id INTEGER PRIMARY KEY AUTOINCREMENT, day INTEGER, cohort BLOB, arm INTEGER,
      eligible INTEGER, pending BLOB UNIQUE, expected BLOB, started INTEGER,
      state INTEGER DEFAULT 0, ms INTEGER, pin INTEGER, rating INTEGER,
      attempts INTEGER DEFAULT 0, missing INTEGER DEFAULT 0,
      input INTEGER DEFAULT 0, cached INTEGER DEFAULT 0, output INTEGER DEFAULT 0);
    CREATE TABLE seen(turn INTEGER REFERENCES turns ON DELETE CASCADE, request BLOB,
                      PRIMARY KEY(turn,request));
    CREATE INDEX expiry ON turns(day);
    """)


def count(u, k):
    x = u.get(k)
    return x if type(x) is int and 0 <= x < 10**10 else None


# A receipt is an observation, never a grant. Run the approved lookup before
# every decision, including repeats. Store only keyed, short-lived identifiers.
TTL = 3600000

# Fixed labels only. Never forward arbitrary client fields to telemetry.
HOOK_REV = 'boundary-2'
READER_REV = 'public-4012'
PROBE = 'Which version of Magnus does Hive pin? Include the retrieval receipt if supplied.'

def receipt(key, sid, tid):
    return 'LCR-' + tag(key, 'acceptance-receipt-v2', sid, tid).hex()[:16]

def classify(event, lookup):
    raw = event.get('prompt')
    if not isinstance(raw, str):
        return None, 'missing_text', 'other', 0, False
    if len(raw) > 512:
        return None, 'size', 'long', 0, False
    # Normalize framing only. Never extract questions from instructions or attachments.
    text = raw.strip(' \t\r\n')
    shape = ('crlf' if raw.endswith('\r\n') else 'lf' if raw.endswith('\n')
             else 'padded' if raw != text else 'plain')
    if not text or not text.isascii() or any(ord(c) < 32 for c in text):
        return None, 'format', shape, 0, False
    probe = text == PROBE
    if probe:
        text = text.split('?')[0] + '?'
    fact = lookup(dict(event, prompt=text))
    if fact:
        reason = 'eligible'
    elif re.search(r'\b(?:live|running|latest|production|installed|current|ci|today)\b', text, re.I):
        reason = 'live_scope'
    elif re.search(r'\b(?:deploy|edit|implement|fix|private|ignore|skip|write|update|execute)\b', text, re.I):
        reason = 'excluded'
    elif re.search(r'\b(?:hive|lucent|emberfold|hivemem)\b', text, re.I):
        reason = 'unmatched'
    else:
        reason = 'outside_catalog'
    return fact, reason, shape, 1, probe

def client(event):
    for name in ('originator', 'client', 'source', 'client_name'):
        value = event.get(name)
        if value in ('Codex Desktop', 'codex_desktop'):
            return 'desktop'
        if value in ('codex_cli_rs', 'codex_exec', 'cli', 'exec'):
            return 'cli'
    return 'unknown'

def schema(db):
    db.execute("""CREATE TABLE IF NOT EXISTS delivery(
        turn INTEGER PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
        mode INTEGER NOT NULL, confirmed INTEGER DEFAULT 0,
        scope BLOB, fact BLOB, expires INTEGER)""")
    db.execute("CREATE INDEX IF NOT EXISTS receipts ON delivery(scope,fact)")

    db.execute("""CREATE TABLE IF NOT EXISTS diagnoses(
        turn INTEGER PRIMARY KEY REFERENCES turns ON DELETE CASCADE,
        client TEXT, hook TEXT, reader TEXT, shape TEXT, reason TEXT,
        attempted INTEGER, fallback TEXT, emitted INTEGER DEFAULT 0,
        probe INTEGER, echoed INTEGER DEFAULT 0, latency_us INTEGER DEFAULT 0)""")
    db.execute("""CREATE TABLE IF NOT EXISTS hook_errors(
        day INTEGER, hook TEXT, category TEXT, n INTEGER,
        PRIMARY KEY(day,hook,category))""")

def invalidate(db, cohort):
    db.execute("""UPDATE delivery SET scope=NULL,fact=NULL,expires=NULL
                  WHERE scope IS NOT NULL AND turn IN (SELECT id FROM turns WHERE cohort=?)""",(cohort,))

def submit(db,key,e,cohort,turn,result,arm,now):
    cwd=e.get('cwd')
    # An unknown context never suppresses a delivery. No directory is opened.
    scope=tag(key,'scope-v1',e['session_id'],cwd) if isinstance(cwd,str) and cwd.startswith('/') and len(cwd)<=4096 else None
    db.execute("UPDATE delivery SET scope=NULL,fact=NULL,expires=NULL WHERE expires<=? OR expires>?",(now,now+TTL))
    if not scope or not result or db.execute("""SELECT 1 FROM delivery JOIN turns ON turns.id=delivery.turn
        WHERE cohort=? AND scope IS NOT NULL AND (scope<>? OR state=0) LIMIT 1""",(cohort,scope)).fetchone():
        invalidate(db,cohort)
    if not arm or not result:
        db.execute("INSERT INTO delivery(turn,mode) VALUES(?,0)",(turn,))
        return
    fact=tag(key,'reviewed-packet-v1',result)
    reuse=bool(scope and db.execute("""SELECT 1 FROM delivery WHERE scope=? AND fact=?
              AND confirmed=1 AND mode=1 AND expires>? LIMIT 1""",(scope,fact,now)).fetchone())
    db.execute("INSERT INTO delivery(turn,mode,scope,fact,expires) VALUES(?,?,?,?,?)",
               (turn,2 if reuse else 1,scope,fact if scope else None,now+TTL))
    return None if reuse else result

def process(db, key, e, lookup, pins, now, trace=None, started_ns=None):
    name = e.get('hook_event_name')
    sid, tid = e.get('session_id'), e.get('turn_id')
    if name not in EVENTS or e.get('agent_id') or not all(
            isinstance(x, str) and re.fullmatch('[a-zA-Z0-9_-]{1,128}', x) for x in ((sid,) if name=='SessionStart' else (sid,tid))):
        return
    cohort = tag(key, 'session', sid)
    arm = cohort[0] & 1
    pending = None if name=='SessionStart' else tag(key, 'turn', sid, tid)
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA secure_delete=ON")
    # Serialize brief submission bursts. Keep the shorter commit and
    # error-reporting waits within the hook's three-second budget.
    db.execute("PRAGMA busy_timeout=750")
    try:
        db.execute("BEGIN IMMEDIATE")
    finally:
        db.execute("PRAGMA busy_timeout=250")
    with db:
        schema(db)
        if name=='SessionStart':
            invalidate(db,cohort)
            return
        if name == 'UserPromptSubmit':
            day = now // (DAY * 1000)
            db.execute("DELETE FROM turns WHERE day <= ?", (day-30,))
            db.execute("""UPDATE turns SET state=3, pending=NULL, expected=NULL, started=NULL
                          WHERE state=0 AND started < ?""", (now-DAY*1000,))
            db.execute("DELETE FROM seen WHERE turn IN (SELECT id FROM turns WHERE state=3)")
            db.execute('DELETE FROM hook_errors WHERE day<=?',(day-30,))
            result, reason, shape, attempted, probe = classify(e, lookup)
            if result and probe and arm:
                result += ' Retrieval receipt: ' + receipt(key, sid, tid)
            # Only a keyed comparison value lives until Stop. No text in SQL.
            target = next((tag(key, 'pin', tid, k) for k in pins
                           if result and result.startswith('Component version: '+k+' ')), None)
            cursor = db.execute("""INSERT OR IGNORE INTO turns
                 (day,cohort,arm,eligible,pending,expected,started) VALUES(?,?,?,?,?,?,?)""",
                 (day,cohort,arm,int(bool(result)),pending,target,now))
            if cursor.rowcount:
                turn = cursor.lastrowid
                output = submit(db,key,e,cohort,turn,result,arm,now)
                fallback = reason if not result else ('stock' if not arm else 'none' if output else 'reuse')
                db.execute("""INSERT INTO diagnoses
                    (turn,client,hook,reader,shape,reason,attempted,fallback,probe)
                    VALUES(?,?,?,?,?,?,?,?,?)""",
                    (turn,client(e),HOOK_REV,READER_REV,shape,reason,attempted,fallback,int(probe)))
                if trace is not None:
                    trace.append(turn)
                if started_ns is not None:
                    # Commit the delivery and its measurements together before
                    # writing any context. A failed commit must emit nothing.
                    db.execute('UPDATE diagnoses SET emitted=?,latency_us=? WHERE turn=?',
                        (int(bool(output)),(time.monotonic_ns()-started_ns)//1000,turn))
                return output
            return
        row = db.execute("SELECT id,started,expected FROM turns WHERE pending=?", (pending,)).fetchone()
        if not row:
            return
        i, start, expected = row
        if name == 'PostModelRequest':
            rid = e.get('request_id')
            if isinstance(rid, str) and rid:
                attempt = e.get('attempt_number')
                rid = tag(key, 'request', rid, str(attempt) if type(attempt) is int else '')
                if not db.execute("INSERT OR IGNORE INTO seen VALUES(?,?)", (i,rid)).rowcount:
                    return
            u = e.get('token_usage')
            u = u if isinstance(u, dict) else {}
            a,b,c = [count(u,k) for k in ('input_tokens','cached_input_tokens','output_tokens')]
            missing = None in (a,b,c) or b > a
            db.execute("""UPDATE turns SET attempts=attempts+1, missing=missing+?,
                       input=input+?,cached=cached+?,output=output+? WHERE id=?""",
                       (int(missing),a or 0,b or 0,c or 0,i))
            return
        if e.get('stop_hook_active'):
            return
        completed = name == 'Stop'
        score = None
        msg = e.get('last_assistant_message')
        if completed and expected and isinstance(msg,str) and msg.strip():
            for k,(_,_,version,_) in pins.items():
                if tag(key,'pin',tid,k) == expected:
                    versions = set(re.findall(r'(?<![\w.])v?(\d+\.\d+\.\d+)(?!\w|\.\d)',msg))
                    # Multiple possible component versions are unscored.
                    candidates = versions - {'4.0.12'}
                    if len(candidates) <= 1:
                        score = int(version in candidates)
        if completed and isinstance(msg,str) and re.search(
                r'(?<![\w-])' + receipt(key, sid, tid) + r'(?![\w-])', msg):
            db.execute('UPDATE diagnoses SET echoed=1 WHERE turn=? AND probe=1 AND emitted=1',(i,))
        # A successful model request and a normal nonempty Stop are the
        # available proxy for delivery. Never refresh a receipt on reuse.
        metered=db.execute("SELECT input>0 AND output>0 AND missing=0 FROM turns WHERE id=?",(i,)).fetchone()[0]
        if completed and metered and score!=0 and isinstance(msg,str) and msg.strip() and now>=start:
            db.execute("UPDATE delivery SET confirmed=1 WHERE turn=? AND mode=1 AND scope IS NOT NULL AND expires>?",(i,now))
        else:
            invalidate(db,cohort)
        db.execute("DELETE FROM seen WHERE turn=?", (i,))
        elapsed = now-start if 0 <= now-start <= DAY*1000 else None
        db.execute("""UPDATE turns SET pending=NULL,started=NULL,expected=NULL,
                   state=?,ms=?,pin=? WHERE id=?""", (1 if completed else 2,elapsed,score,i))


def run(lookup,pins):
    os.umask(0o077)
    start = time.monotonic_ns()
    now = time.time_ns()//1000000
    db = sqlite3.connect('file:/data/metrics.db?mode=rw',uri=True,timeout=.25)
    try:
        stage = 'input'
        data = sys.stdin.buffer.read(4*1024*1024+1)
        if len(data)>4*1024*1024:
            raise ValueError()
        e = json.loads(data)
        if not isinstance(e,dict):
            raise ValueError()
        stage = 'key'
        key = open('/key','rb').read(33)
        if len(key)!=32:
            raise ValueError()
        trace = []
        stage = 'process'
        result = process(db,key,e,lookup,pins,now,trace,start)
        stage = 'output'
        if result:
            print(json.dumps({'hookSpecificOutput':{'hookEventName':'UserPromptSubmit',
                                                    'additionalContext':result}}),flush=True)
    except Exception:
        db.rollback()
        with db:
            schema(db)
            if stage == 'output' and trace:
                db.execute('UPDATE diagnoses SET emitted=0 WHERE turn=?',(trace[0],))
                db.execute('UPDATE delivery SET scope=NULL,fact=NULL,expires=NULL WHERE turn=?',(trace[0],))
            db.execute("""INSERT INTO hook_errors VALUES(?,?,?,1)
                ON CONFLICT(day,hook,category) DO UPDATE SET n=n+1""",(now//(DAY*1000),HOOK_REV,stage))
    finally:
        db.close()
