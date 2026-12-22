"""Deterministic source archive. No local install paths, caches or state."""
import hashlib,tarfile,gzip,io,sys
from pathlib import Path
folder=Path(__file__).resolve().parent
repo=folder
name='lucent-codex-memory-0.1.0-rc.2'
files=[('tools/'+f)for f in 'build_hook.py build_field.py build_extension.py public_hook.py public_extension.py field.py field_report.py end_field.py trial_review.py topic.py facts.json'.split()]+['test/'+f+'.py'for f in ['revision_trial','field_trial','public_hook']]
sources={f:repo/f for f in files}
sources.update({f:folder/f for f in ['trial.py','check.py','README.md','CHANGELOG.md']})
data={f:p.read_bytes() for f,p in sources.items()}
def sha(d):return hashlib.sha256(d).hexdigest()
data['SHA256SUMS']=''.join(sha(data[f])+'  '+f+'\n'for f in sorted(data)).encode()
for key,raw in data.items():
 if any(word in raw for word in [b'/home/',b'OPENAI_API_KEY',b'BEGIN PRIVATE KEY',b'auth.json',b'trusted_hash']):raise ValueError(key)
out=Path(sys.argv[1]);out.mkdir(mode=0o700,parents=True,exist_ok=True)
artifact=out/(name+'.tar.gz')
with artifact.open('xb')as f,gzip.GzipFile(fileobj=f,mode='wb',filename='',mtime=0)as z,tarfile.open(fileobj=z,mode='w')as bundle:
 for path,raw in sorted(data.items()):
  entry=tarfile.TarInfo(name+'/'+path);entry.size=len(raw);entry.mode=0o644
  bundle.addfile(entry,io.BytesIO(raw))
with (out/(artifact.name+'.sha256')).open('x')as f:f.write(sha(artifact.read_bytes())+'  '+artifact.name+'\n')
print(artifact,len(data),'files')
