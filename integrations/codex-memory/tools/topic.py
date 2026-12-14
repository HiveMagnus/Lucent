"""Conservative local selection. No retrieval, network, model, or logging."""
import re
from collections import Counter

BLOCK = re.compile(r"\b(?:no memory|skip memory|only the files|files only|code only|ambiguous|disagree|versus|compare|both|either|conflict\w*|or|unspecified|unclear|two subjects|do not use|ignore|other project)\b|\w+\.\w+|[\\/@]", re.I)
STOP = set("a an and are as at be by do does for from how i in is it its my of on our should that the their this to we what when where which who with use used current default latest chosen decision team name check status".split())


def terms(text):
    def stem(word):
        if word.endswith('ies') and len(word)>5:
            return word[:-3]+'y'
        if word.endswith('s') and not word.endswith('ss') and len(word)>4:
            return word[:-1]
        return word
    return {stem(w) for w in re.findall(r'[a-z0-9]+',text.lower()) if w not in STOP and len(w)>2}


def route(request, catalog):
    fallback = ('A', None)
    if not isinstance(request,str) or not 1 <= len(request) <= 512 or BLOCK.search(request):
        return fallback
    if not isinstance(catalog,dict) or len(catalog)>128:
        return fallback
    if any(not re.fullmatch('[a-z][a-z0-9_-]{0,39}', key) or not isinstance(value,str) or len(value)>256
           for key,value in catalog.items()):
        return fallback
    ids=set(re.findall('[a-z0-9_-]+',request.lower())).intersection(catalog)
    if len(ids)>1:
        return fallback
    words=terms(request)
    profiles={k:terms(v) for k,v in catalog.items()}
    frequencies=Counter(w for bag in profiles.values() for w in bag)
    # Descriptors are reviewed vocabulary, never task answers. Require two
    # independent signals including one that distinguishes this subject.
    candidates={k for k,bag in profiles.items() if len(words & bag)>=2 and
                any(frequencies[w]==1 for w in words & bag)}
    hits=candidates | ids
    return ('P',next(iter(hits))) if len(hits)==1 else fallback
