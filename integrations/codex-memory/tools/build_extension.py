"""Stage reviewed public metadata. Never modifies the active hooks or metrics."""
import hashlib
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import time

HERE=Path(__file__).resolve().parent
FIXED={
    'lucent':('Lucent','package.json','@hivemagnus/lucent','0.5.0'),
    'emberfold':('Emberfold','packages/core/package.json','@hivemagnus/emberfold','0.11.0'),
    'hivemem':('HiveMem','ts-core/package.json','@hivemagnus/hivemem-server','1.18.0'),
    'sdk':('HiveMem','sdks/typescript/package.json','@hivemagnus/hivemem-sdk','1.6.0')
}

def collect(base):
    pins=json.loads((HERE.parent/'lc/public/pins.json').read_text())
    facts={}
    for key,(name,path,package,version) in FIXED.items():
        revision=pins[name]['revision']
        def git(*args):
            return subprocess.check_output(['/usr/bin/git','-C',base/name,'--no-replace-objects',*args],
                env={'PATH':'/usr/bin:/bin','GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null',
                     'GIT_ALLOW_PROTOCOL':'','GIT_NO_LAZY_FETCH':'1'},timeout=4)
        def blob(rel):
            raw=git('show',revision+':'+rel)
            if hashlib.sha256(raw).hexdigest()!=pins[name]['files'][rel]:
                raise ValueError('source changed')
            return raw
        if git('rev-parse','HEAD').decode().strip()!=revision:
            raise ValueError('unexpected revision')
        data=json.loads(blob(path))
        if data.get('name')!=package or data.get('version')!=version:
            raise ValueError('unexpected manifest')
        date=None
        if key!='sdk':
            date='2026-12-13'
            if blob('CHANGELOG.md').decode().splitlines()[4] not in ('## '+version+' - '+date,'## ['+version+'] - '+date):
                raise ValueError('unexpected heading')
        facts[key]=[name,revision,path,version,date]
    return facts

def stage(base,root,dest,until):
    if until<=time.time() or until>time.time()+7*86400:
        raise ValueError('expected up to seven days')
    os.umask(0o077)
    if base is None:
        raw=(HERE/'facts.json').read_bytes()
        if hashlib.sha256(raw).hexdigest()!='ce43fa17fea6084003e7d49043bc1381539e4885b90c3f439d8de5ef6e9cc125':
            raise ValueError('unreviewed snapshot')
        facts=json.loads(raw)
    else:
        facts=collect(base)
    hooks=json.loads((root/'field/hooks.json').read_text())
    old={v[0]['hooks'][0]['command'] for v in hooks['hooks'].values()}
    if len(old)!=1:raise ValueError('unexpected prior commands')
    command=old.pop()
    argv=shlex.split(command.removesuffix(' 2>/dev/null || :'))
    for src in (root/'reader.py',root/'field/field.py'):
        if hashlib.sha256(src.read_bytes()).hexdigest() not in command:
            raise ValueError('unverified prior bundle')
    ext=(HERE/'public_extension.py').read_bytes()
    digest=hashlib.sha256(ext).hexdigest()
    dest.mkdir(mode=0o700)
    (dest/'extension.py').write_bytes(ext)
    (dest/'enabled').write_text('yes')
    idx=argv.index('--chdir')
    argv[idx:idx]=['--ro-bind-try',str(dest/'extension.py'),'/extension.py',
                   '--ro-bind-try',str(dest/'enabled'),'/enabled']
    old_end="run(ns['context'],ns['PINS'])"
    if not argv[-1].endswith(old_end):raise ValueError('unexpected launcher')
    argv[-1]=argv[-1][:-len(old_end)]+f"""
lookup=ns['context']
try:
    ext=open('/extension.py','rb').read(65537)
    if open('/enabled','rb').read(4)==b'yes' and hashlib.sha256(ext).hexdigest()=='{digest}':
        extension={{}}
        exec(ext,extension)
        lookup=extension['extend'](lookup,{facts!r},{until})
except OSError:
    pass
run(lookup,ns['PINS'])"""
    for event in hooks['hooks'].values():
        event[0]['hooks'][0]['command']=shlex.join(argv)+' 2>/dev/null || :'
    (dest/'hooks.json').write_text(json.dumps(hooks,indent=2)+'\n')
    (dest/'expiry').write_text(str(until))
