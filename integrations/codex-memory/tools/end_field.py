#!/usr/bin/python3 -I
"""Restore the exact previous public-only hook. Preserve unrelated settings."""
import os
from pathlib import Path
import tempfile

def restore(root, active):
    current=root/'field/hooks.json'
    old=root/'hooks.json'
    if active.is_symlink() or active.read_bytes()!=current.read_bytes():
        raise ValueError('Hooks changed. Review manually before restoring.')
    fd,name=tempfile.mkstemp(dir=active.parent)
    try:
        with os.fdopen(fd,'wb') as f:
            f.write(old.read_bytes())
        if active.read_bytes()!=current.read_bytes():
            raise ValueError('Hooks changed during restore')
        os.replace(name,active)
        (root/'field/key').rename(root/'field/key.disabled')
    finally:
        Path(name).unlink(missing_ok=True)

if __name__=='__main__':
    restore(Path(__file__).resolve().parents[1],Path.home()/'.codex/hooks.json')
    print('Restored the public-only hook. Review it in /hooks and start a fresh session.')
