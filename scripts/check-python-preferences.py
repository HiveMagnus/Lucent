"""Exercise both SDK surfaces against the disposable server provided on stdin."""
import asyncio
import json
import sys
from hashlib import sha256

from hivemem_sdk import HiveMemClient, AsyncHiveMemClient

config = json.load(sys.stdin)
owner = config.pop("owner")
identity = dict(owner=owner, lineage=sha256(b"python").hexdigest())
revision = sha256(b"alpha").hexdigest()
marker = sha256(b"beta").hexdigest()
with HiveMemClient(**config) as c:
    saved = c.project_preference(**identity, revision=revision, content="synthetic", supersedes=None)
    assert c.read_preference(saved["id"], **identity, revision=revision)["value"] == "synthetic"


async def verify():
    async with AsyncHiveMemClient(**config) as c:
        result = await c.reconcile_preference(**identity, revision=marker, pending=revision, supersedes=None, mode="suppress")
        assert await c.read_preference(result["id"], **identity, revision=marker) == {"state":"withdrawn","value":None}

asyncio.run(verify())
