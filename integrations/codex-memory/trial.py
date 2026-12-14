"""Stage or remove one self-contained trial, without editing Codex trust."""
import argparse,json,os,shutil,subprocess,sys,time
from pathlib import Path
here=Path(__file__).resolve().parent
sys.path.insert(0,str(here/'tools'))
import build_hook,build_field,build_extension
def stage(root):
    if not all(Path(p).exists()for p in ['/usr/bin/bwrap','/usr/bin/python3.12','/lib/x86_64-linux-gnu','/lib64']):
        raise SystemExit('Requires x86-64 Linux with bubblewrap and system Python 3.12')
    start=int(time.time())
    build_hook.build(root)
    build_field.build(root)
    dest=root/'reviewed-v4'
    build_extension.stage(None,root,dest,start+7*86400)
    shutil.copyfile(here/'tools/trial_review.py',dest/'review.py')
    (dest/'start.json').write_text(json.dumps(dict(started=start,last_id=0,rows=0)))
    print('Staged privately at',root)
    print('Inspect',dest/'hooks.json','before enabling.')
def main():
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument('action',choices=['stage','enable','report','disable'])
    args=parser.parse_args()
    home=Path(os.environ.get('CODEX_HOME',Path.home()/'.codex')).expanduser().resolve()
    root=home/'lucent-revision-trial'
    bundle=root/'reviewed-v4/hooks.json'
    active=home/'hooks.json'
    if args.action=='stage':
        if root.exists() or root.is_symlink():raise SystemExit('Trial directory exists. Refusing to overwrite.')
        stage(root)
        return
    if root.is_symlink() or not root.is_dir():raise SystemExit('Stage the trial first.')
    if args.action=='report':
        subprocess.run(['/usr/bin/python3.12','-ISB',root/'field/report.py'],check=True)
        subprocess.run(['/usr/bin/python3.12','-ISB',root/'reviewed-v4/review.py'],check=True)
        return
    if args.action=='enable':
        if active.exists() or active.is_symlink():raise SystemExit('Existing hooks.json. Refusing to replace it.')
        if not (root/'reader.py').is_file():raise SystemExit('Trial disabled.')
        if int((root/'reviewed-v4/expiry').read_text())<=time.time():raise SystemExit('Trial staging expired.')
        with active.open('xb')as f:f.write(bundle.read_bytes())
        print('Review all five entries with /hooks in a new Codex session. Trust is unchanged.')
    else:
        reader=root/'reader.py'
        if reader.exists():reader.rename(root/'reader.disabled')
        if active.is_symlink() or (active.exists() and active.read_bytes()!=bundle.read_bytes()):
            raise SystemExit('Trial disabled. Custom hooks file preserved. Remove the trial entries manually.')
        if active.exists():active.unlink()
        print('Disabled. Start a fresh conversation. Local reports remain in',root)
if __name__=='__main__':main()
