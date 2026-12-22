#!/usr/bin/python3 -I
"""Read aggregate field metrics or attach a binary grade to one completed turn."""
import argparse
from collections import Counter
import math
from pathlib import Path
import sqlite3
import statistics
import time


def fraction(n,d):
    return f'{n}/{d} ({100*n/d:.1f}%)' if d else '—'


def report(rows):
    print(f'Observed submissions {len(rows)} · sessions {len(set(r["cohort"] for r in rows))}')
    for name,arm in [('Stock',0),('Prefetch',1)]:
        s=[r for r in rows if r['arm']==arm]
        hits=sum(r['eligible'] for r in s)
        print(f'{name} · sessions {len(set(r["cohort"] for r in s))} · '
              f'{"would retrieve" if not arm else "eligible for delivery"} {fraction(hits,len(s))} · '
              f'{"would fall back" if not arm else "fallback"} {fraction(len(s)-hits,len(s))}')
    print('Interrupted / pending / expired',*(sum(r['state']==i for r in rows) for i in (2,0,3)))
    print('Observed tokens including unfinished turns',sum(r['input']+r['output'] for r in rows),
          '· attempts missing usage',sum(r['missing'] for r in rows))
    print('Group | arm | done/started | metered | mean tokens | mean uncached | median s | p95 s | pin match | human correct')
    for group,eligible in [('all',None),('eligible',1),('fallback',0)]:
        for arm in (0,1):
            s=[r for r in rows if r['arm']==arm and (eligible is None or r['eligible']==eligible)]
            done=[r for r in s if r['state']==1]
            metered=[r for r in done if r['attempts'] and not r['missing']]
            durations=sorted(r['ms']/1000 for r in done if r['ms'] is not None)
            def mean(discount):
                return str(round(statistics.mean(r['input']+r['output']-discount*r['cached']
                                                 for r in metered))) if metered else '—'
            def score(k):
                grades=[r[k] for r in done if r[k] is not None]
                return fraction(sum(grades),len(grades))
            print(group,['stock','prefetch'][arm],f'{len(done)}/{len(s)}',len(metered),
                  mean(0),mean(1),f'{statistics.median(durations):.2f}' if durations else '—',
                  f'{durations[math.ceil(.95*len(durations))-1]:.2f}' if durations else '—',
                  score('pin'),score('rating'),sep=' | ')
    print('Pin match checks version presence only. Missing scores are excluded. Compare eligible turns first.')


def diagnostics(db,cutoff):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='diagnoses'").fetchone():
        return
    rows=db.execute("""SELECT d.*,v.mode,v.confirmed,t.eligible FROM diagnoses d
        JOIN turns t ON d.turn=t.id JOIN delivery v ON v.turn=t.id
        WHERE t.day>?""",(cutoff,)).fetchall()
    probes=[r for r in rows if r['probe']]
    print('Diagnostic probes / emitted / proof echoes', len(probes), sum(r['emitted'] for r in probes),
          sum(r['echoed'] for r in probes))
    rows=[r for r in rows if not r['probe']]
    print('Instrumented ordinary submissions',len(rows))
    for name in ('client','hook','reader','shape','reason','fallback'):
        print(name,dict(Counter(r[name] for r in rows)))
    print('Lookup attempts / emitted / normal metered Stop / reuse',
          sum(r['attempted'] for r in rows),sum(r['emitted'] for r in rows),
          sum(r['confirmed'] and r['emitted'] for r in rows),
          sum(r['mode']==2 for r in rows))
    elapsed=sorted(r['latency_us'] for r in rows if r['latency_us'])
    if elapsed:
        print('Submit handler microseconds median / p95',statistics.median(elapsed),
              elapsed[math.ceil(.95*len(elapsed))-1])
    print('Recorded handler errors',dict(db.execute(
        'SELECT category,sum(n) FROM hook_errors WHERE day>? GROUP BY category',(cutoff,))))


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--days',type=int,choices=range(1,31),default=30)
    parser.add_argument('action',nargs='?',choices=['report','rate'],default='report')
    parser.add_argument('grade',nargs='?',choices=['correct','incorrect','clear'])
    args=parser.parse_args()
    root=Path(__file__).resolve().parent
    db=sqlite3.connect((root/'data/metrics.db').as_uri()+'?mode=rw',uri=True)
    db.row_factory=sqlite3.Row
    cutoff=int(time.time()//86400)-args.days
    diagnosed = db.execute("SELECT 1 FROM sqlite_master WHERE name='diagnoses'").fetchone()
    ordinary = ' AND NOT EXISTS (SELECT 1 FROM diagnoses WHERE turn=turns.id AND probe=1)' if diagnosed else ''
    if args.action=='rate':
        if not args.grade:
            parser.error('Give correct, incorrect or clear')
        # Identify the last submission, never silently grade an earlier pending turn.
        with db:
            db.execute('BEGIN IMMEDIATE')
            row=db.execute('SELECT id,state FROM turns WHERE day>? ORDER BY id DESC LIMIT 1',(cutoff,)).fetchone()
            if not row or row['state']!=1:
                parser.error('Latest submission unavailable or unfinished')
            if diagnosed and db.execute('SELECT 1 FROM diagnoses WHERE turn=? AND probe=1',(row['id'],)).fetchone():
                parser.error('A diagnostic probe cannot receive a rating')
            db.execute('UPDATE turns SET rating=? WHERE id=?',
                       ({'correct':1,'incorrect':0,'clear':None}[args.grade],row['id']))
        print('Latest submission rating updated.')
    else:
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='delivery'").fetchone():
            print('Revision trial · emitted / confirmed / reused',*db.execute(
                'SELECT coalesce(sum(mode=1),0),coalesce(sum(confirmed),0),coalesce(sum(mode=2),0) FROM delivery JOIN turns ON turns.id=delivery.turn WHERE day>?' + ordinary,(cutoff,)).fetchone())
        diagnostics(db,cutoff)
        report(db.execute('SELECT * FROM turns WHERE day>?' + ordinary,(cutoff,)).fetchall())
    db.close()


if __name__=='__main__':
    main()
