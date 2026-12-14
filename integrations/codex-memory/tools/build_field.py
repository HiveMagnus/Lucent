"""Build a measurement wrapper around the unchanged public reader."""
import hashlib
import json
import os
from pathlib import Path
import shlex
import sqlite3
import sys
from field import initialize, EVENTS


def build(root):
    os.umask(0o077)
    root = root.resolve()
    reader = root/'reader.py'
    digest = hashlib.sha256(reader.read_bytes()).hexdigest()
    if digest != 'b400381b7020eea2ab3d1e2a41ebf48ffac680e63723eef02864633ac98a8e55':
        raise ValueError("unexpected public reader")
    folder = root/'field'
    folder.mkdir()
    for name,dest in (("field_report.py","report.py"),("end_field.py","end.py")):
        target=folder/dest
        target.write_bytes(Path(__file__).with_name(name).read_bytes())
        target.chmod(0o700)
    (folder/'data').mkdir()
    (folder/'key').write_bytes(os.urandom(32))
    db = sqlite3.connect(folder/'data/metrics.db')
    initialize(db)
    db.close()
    code = Path(__file__).with_name('field.py').read_bytes()
    (folder/'field.py').write_bytes(code)
    check = ("import hashlib;d=open('/reader.py','rb').read(65537);"
             "m=open('/field.py','rb').read(65537);"
             f"assert hashlib.sha256(d).hexdigest()=='{digest}';"
             f"assert hashlib.sha256(m).hexdigest()=='{hashlib.sha256(code).hexdigest()}';"
             "ns={'__name__':'__main__'};exec(d.split(b'\\nif __name__ == \"__main__\":')[0],ns);"
             "exec(m);run(ns['context'],ns['PINS'])")
    cmd = ['/usr/bin/bwrap','--unshare-user','--unshare-all','--die-with-parent',
           '--new-session','--clearenv','--cap-drop','ALL','--disable-userns']
    for path in ('/usr/bin/python3.12','/usr/lib/python3.12','/lib/x86_64-linux-gnu','/lib64'):
        cmd.extend(['--ro-bind',path,path])
    for src in (reader,folder/'field.py',folder/'key'):
        cmd.extend(['--ro-bind',str(src),'/'+src.name])
    cmd.extend(['--bind',str(folder/'data'),'/data','--chdir','/','--remount-ro','/',
                '/usr/bin/python3.12','-ISB','-c',check])
    hook = {'type':'command','command':shlex.join(cmd)+' 2>/dev/null || :','timeout':3}
    spec = {'hooks':{event:[{'hooks':[hook]}] for event in EVENTS}}
    (folder/'hooks.json').write_text(json.dumps(spec,indent=2)+'\n')


if __name__=='__main__':
    build(Path(sys.argv[1]))
