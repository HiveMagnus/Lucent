"""Build into an empty private directory. No edits to Codex settings."""
from pathlib import Path
import hashlib
import json
import shlex
import sys


def build(root):
    root = root.resolve()
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    tools = Path(__file__).parent
    data = b"\n".join((tools / name).read_bytes() for name in ("topic.py", "public_hook.py"))
    (root / "reader.py").write_bytes(data)
    digest = hashlib.sha256(data).hexdigest()
    check = ("import hashlib;d=open('/reader.py','rb').read(65537);"
             f"len(d)<=65536 and hashlib.sha256(d).hexdigest()=='{digest}' and exec(d)")
    cmd = ["/usr/bin/bwrap", "--unshare-user", "--unshare-all", "--die-with-parent", "--new-session",
           "--clearenv", "--cap-drop", "ALL", "--disable-userns"]
    for name in ("/usr/bin/python3.12", "/usr/lib/python3.12", "/lib/x86_64-linux-gnu", "/lib64"):
        cmd.extend(["--ro-bind", name, name])
    cmd.extend(["--ro-bind", str(root / "reader.py"), "/reader.py", "--chdir", "/",
                "--remount-ro", "/", "/usr/bin/python3.12", "-ISB", "-c", check])
    hook = {"type": "command", "command": shlex.join(cmd) + " 2>/dev/null || :", "timeout": 3}
    spec = {"hooks": {"UserPromptSubmit": [{"hooks": [hook]}]}}
    (root / "hooks.json").write_text(json.dumps(spec, indent=2) + "\n")
    return hook["command"]


if __name__ == "__main__":
    build(Path(sys.argv[1]))
