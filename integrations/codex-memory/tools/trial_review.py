#!/usr/bin/python3 -I
"""Seven-day local numeric report. Does not call a model or open transcripts."""
from pathlib import Path
from statistics import median
import json,sqlite3,os,time,math


def summarize(db,first):
    result={}
    diagnosed = db.execute("SELECT 1 FROM sqlite_master WHERE name='diagnoses'").fetchone()
    # Older readers had no receipt probes and did not create this table.
    ordinary = ' AND NOT EXISTS (SELECT 1 FROM diagnoses WHERE turn=turns.id AND probe=1)' if diagnosed else ''
    for arm,name in enumerate(('stock','prefetch')):
        rows=list(db.execute('SELECT cohort,eligible,state,ms,input+output,input+output-cached,attempts,missing,pin,rating FROM turns WHERE id>? AND arm=?' + ordinary,(first,arm)))
        eligible=[r for r in rows if r[1]]
        done=[r for r in eligible if r[2]==1]
        usable=[r for r in done if r[6]>0 and not r[7]]
        seconds=sorted(r[3]/1000 for r in done if r[3] is not None)
        def grades(i):
            vals=[r[i] for r in done if r[i] is not None]
            return {'graded':len(vals),'correct':sum(vals)}
        result[name]=dict(turns=len(rows),sessions=len(set(r[0] for r in rows)),
            eligible=len(eligible),fallback=len(rows)-len(eligible),
            eligible_sessions=len(set(r[0] for r in eligible)),completed=len(done),
            interrupted=sum(r[2]==2 for r in eligible),incomplete=sum(r[2] in (0,3) for r in eligible),
            missing_usage=sum(r[7] for r in eligible),metered=len(usable),
            average_tokens=round(sum(r[4] for r in usable)/len(usable)) if usable else None,
            average_uncached=round(sum(r[5] for r in usable)/len(usable)) if usable else None,
            median_seconds=median(seconds) if seconds else None,
            p95_seconds=seconds[math.ceil(.95*len(seconds))-1] if seconds else None,
            single_pin_presence=grades(8),manual=grades(9))
    result['decision']='insufficient eligible sessions' if min(r['eligible_sessions'] for r in result.values())<30 else 'review session mix and graded coverage before expanding'
    result['scope']='Eligible public snapshot requests since activation, excluding diagnostic probes. Pin presence is not answer accuracy.'
    if db.execute("SELECT 1 FROM sqlite_master WHERE name='delivery'").fetchone():
        counts=db.execute("""SELECT count(*),coalesce(sum(mode=1),0),coalesce(sum(confirmed),0),
            coalesce(sum(mode=2),0) FROM delivery JOIN turns ON turns.id=delivery.turn WHERE turns.id>?""" + ordinary,(first,)).fetchone()
        result['revision_trial']=dict(zip(('observed','emitted','confirmed','reused'),counts))
    if diagnosed:
        counts = db.execute("""SELECT count(*) FILTER (WHERE t.arm=0),count(*) FILTER (WHERE t.arm=1),
            coalesce(sum(d.emitted),0),coalesce(sum(d.echoed),0)
            FROM diagnoses d JOIN turns t ON t.id=d.turn WHERE d.probe=1 AND d.turn>?""",(first,)).fetchone()
        result['diagnostic_probes'] = dict(zip(('stock','prefetch','emitted','echoed'), counts))
    return result


if __name__=='__main__':
    os.umask(0o077)
    root=Path(__file__).resolve().parent
    info=json.loads((root/'start.json').read_text())
    with sqlite3.connect((root.parent/'field/data/metrics.db').as_uri()+'?mode=ro',uri=True) as db:
        out=summarize(db,info['last_id'])
    out.update(started=info['started'],measured_at=int(time.time()),review_due=int((root/'expiry').read_text()))
    s=json.dumps(out,indent=2)+'\n'
    if out['measured_at']>=out['review_due']:
        # One-shot. Do not replace an existing review.
        try:
            with (root/'review.json').open('x') as f:f.write(s)
        except FileExistsError:pass
    print(s,end='')
