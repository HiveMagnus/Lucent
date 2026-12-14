"""Additional static reviewed facts for the local trial. Never echoes input."""
import re
import time

NAMES = ('lucent', 'emberfold', 'hivemem')
LABEL = {'lucent': 'Lucent', 'emberfold': 'Emberfold', 'hivemem': 'HiveMem server',
         'sdk': 'HiveMem TypeScript SDK'}
EXCLUDE = re.compile(
    r'[\n\r`@/\\]|\d|\b(?:ignore|skip|memory|only|private|running|current\w*|installed|'
    r'publish\w*|deploy\w*|latest|or|push|update|merge|production|execute|upgrade|python|pypi|'
    r'cli|plugin|depend\w*|requirements?|runtime|lockfile|except|exclude|without|not|never|'
    r'fix|write|debug|implement|patch|edit|change|live|today|ci|status|stock|test|older|'
    r'previous|branch|local|working tree|npm registry|hive|other project|no context)\b',re.I)


def extend(old_reader, facts, deadline):
    def context(event):
        old = old_reader(event)
        if old or int(time.time()) >= deadline:
            return old
        if not isinstance(event,dict) or event.get('hook_event_name')!='UserPromptSubmit':
            return None
        q = event.get('prompt')
        if not isinstance(q,str) or len(q)>400 or EXCLUDE.search(q):
            return None
        words = set(re.findall('[a-z]+',q.lower()))
        names = [k for k in NAMES if re.search(r'\b'+k+r'\b',q,re.I)]
        # Only explicitly named projects. Multi-project joins require Lucent as origin.
        if not names or (len(names)>1 and ('lucent' not in names or
                re.search(r'\b(lucent|hivemem|emberfold)\b',q,re.I).group().lower()!='lucent')):
            return None
        date = bool(words & {'date','dates','when'})
        version = bool(words & {'version','versions'})
        if date and 'changelog' not in words:
            return None
        if not (date or version):
            return None
        if 'sdk' in words and ('hivemem' not in names or date):
            return None
        if 'sdk' in words:
            if 'server' not in words:
                names.remove('hivemem')
            names.append('sdk')
        if len(names)>3:
            return None
        entries=[]
        for name in names:
            project,rev,path,value,day=facts[name]
            kind = 'changelog heading' if date else 'manifest'
            shown = (value+' dated '+day if version else day) if date else value
            location='CHANGELOG.md#L5' if date else path
            label=project if date else LABEL[name]
            entries.append(f'{label} {kind} {shown} https://github.com/HiveMagnus/{project}/blob/{rev}/{location}')
        result='Reviewed public snapshots. No live status, compatibility or authorization. '+' | '.join(entries)
        return result if len(result.encode())<=512 else None
    return context
