// Build a self-contained viewer from aggregate counts only. No transcripts or model answers.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
const dir = process.argv[2];
const names = {
  history: 'Full history',
  rolling: 'Rolling state',
  edits: 'Field edits',
  field: 'Owner-filtered history',
  ledger: 'Lucent + Emberfold',
  periodic: 'Refresh every six',
  focused: 'Focused ledger',
  combined: 'Disagreement review',
  definitions: 'Field definitions',
  plainRetain: 'History + retain',
  retain: 'Definitions + retain',
  routed: 'Known service',
  routedRetain: 'Known service + retain',
};
const groups = [
  ['long', 'Four speakers', '36 turns per conversation · two decision makers, two observers · controlled pilot'],
  [
    'continuity',
    'Five speakers',
    '48 turns per conversation · three decision makers, one observer, one assistant · journal reopened after turn 24',
  ],
  [
    'endurance',
    'Original dialogue',
    '38–50 messages per conversation · score each user turn · last observed service values',
  ],
  [
    'transfer-long',
    '60-turn transfer',
    'Five speakers · new subjects, repeated changes, rotating decision order · journal reopened after turn 30',
  ],
  [
    'services',
    'Service context',
    'Transfer sample · 12 new conversations · service identity from annotations for the two routing controls',
  ],
];
const n = z.number().nonnegative();
const summary = z.object({
  turns: n,
  correct: n,
  fields: n,
  fieldsCorrect: n,
  input: n,
  output: n,
  totalMs: n,
  medianMs: n,
  p95Ms: n,
  calls: n,
});
const data = groups.map(([name, title, subtitle]) => {
  const report = JSON.parse(readFileSync(join(dir, name, 'report.json'), 'utf8'));
  const source = name === 'services' ? report.transfer : report;
  if (name === 'continuity')
    source.policies.combined = JSON.parse(readFileSync(join(dir, name, 'disagreement.json'), 'utf8')).summary;
  if (name === 'long') source.policies.field = JSON.parse(readFileSync(join(dir, name, 'replay.json'), 'utf8')).field;
  const policies = Object.entries(source.policies).map(([key, r]) => {
    if (!Object.hasOwn(names, key)) throw Error('Unexpected method');
    const series = z.array(summary).min(1).parse(r.cumulative);
    const end = series.at(-1);
    if (
      end.turns !== r.all.turns ||
      end.correct !== r.all.correct ||
      Math.abs(end.totalMs - r.all.totalMs) > 0.01 ||
      end.input + end.output !== r.all.tokens
    )
      throw Error('Cumulative mismatch');
    return { key, name: names[key], series, terminal: summary.parse(r.last), perfect: n.parse(r.perfect) };
  });
  return { name, title, subtitle, policies };
});
const csv = [
  'study,method,through_turn,observations,all_correct,correct_fields,fields,model_calls,input_tokens,output_tokens,cumulative_ms,median_ms,p95_ms',
];
for (const study of data)
  for (const p of study.policies)
    for (const [i, s] of p.series.entries())
      csv.push(
        [
          study.name,
          p.key,
          i + 1,
          s.turns,
          s.correct,
          s.fieldsCorrect,
          s.fields,
          s.calls,
          s.input,
          s.output,
          Math.round(s.totalMs),
          Math.round(s.medianMs),
          Math.round(s.p95Ms),
        ].join(','),
      );
writeFileSync(join(dir, 'continuity.csv'), csv.join('\n') + '\n', { mode: 0o600 });
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,"><title>Lucent · Conversation continuity</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#e9eef4;background:#101921;font:16px/1.48 system-ui,sans-serif;font-variant-numeric:tabular-nums}main{max-width:1140px;padding:36px 24px;margin:auto}h1{font-size:clamp(28px,4vw,46px);line-height:1.1;letter-spacing:-.04em;margin:12px 0}p{color:#b9c9d7;max-width:90ch;margin:10px 0 22px}small{color:#77ddd3;font-weight:700;letter-spacing:.13em}button,select{font:inherit;color:inherit;background:#1b2c3b;border:1px solid #455764;border-radius:7px;padding:8px 14px;cursor:pointer}button[aria-pressed=true]{background:#96ebe0;color:#102831;border-color:#96ebe0}section{border:1px solid #334554;background:#15222e;border-radius:12px;padding:18px;margin:18px 0}.row{display:flex;flex-wrap:wrap;align-items:center;gap:9px}label{font-weight:600}input{flex:1;min-width:130px;accent-color:#66dacf}svg{width:100%;display:block;touch-action:pan-y}svg text{fill:#bccbd8;font:14px system-ui,sans-serif}table{width:100%;white-space:nowrap;border-collapse:collapse;font-size:14px}th,td{text-align:right;padding:11px 10px;border-bottom:1px solid #354552}th:first-child,td:first-child{text-align:left}th{color:#c0cfda;font-weight:500}td:first-child{font-weight:600}i{display:inline-block;width:11px;height:11px;border-radius:50%;margin-right:7px}.scroll{overflow:auto}h2{font-size:20px;margin:24px 0 4px}#legend{gap:8px 22px;font-size:14px}.note{font-size:14px;margin-bottom:0}a{color:#91efe2}@media(max-width:650px){main{padding:22px 12px}section{padding:12px}button,select{font-size:14px}svg text{font-size:17px}}
.line{background:none;border:0;padding:4px 0;color:#dfeaf5}.line[aria-pressed=true]{background:none;color:white;text-decoration:underline;text-underline-offset:5px}#legend{gap:6px 16px}
</style><main>
<small>LUCENT RESEARCH &nbsp; / &nbsp; QWEN4-35B-A3B</small><h1>Conversation continuity</h1>
<p>How well does the model keep three decisions current as a conversation unfolds? A turn earns credit only when all three fields are correct.</p>
<div id="tabs" class="row"></div><p id="subtitle"></p>
<section><div class="row"><label for="metric">Cumulative measure</label>
<select id="metric"><option>All fields correct (%)</option><option>Individual fields correct (%)</option><option>Total tokens</option><option>Total time (s)</option><option>Mean time per turn (s)</option></select></div>
<svg viewBox="0 0 940 308" id="plot" role="img" aria-label="Cumulative comparison by turn"></svg>
<div id="legend" class="row"></div><p class="note">Select a method in the legend to highlight its trajectory.</p><br>
<div class="row"><label for="turn" id="at"></label><input type="range" id="turn" min="1"><button id="reset">Last turn</button></div></section>
<h2 id="heading"></h2><div class="scroll"><table><thead><tr><th>Method</th><th>Correct</th><th>Accuracy</th><th>Calls</th><th>Tokens</th><th>Total s</th><th>Mean s</th><th>P95 s</th></tr></thead><tbody id="results"></tbody></table></div>
<h2>End of conversation</h2><div class="scroll"><table><thead><tr><th>Method</th><th>Final state correct</th><th>Every turn correct</th></tr></thead><tbody id="terminal"></tbody></table></div>
<p class="note" id="caveat"></p>
<p class="note">Cumulative rows include all observations through the selected turn. Time sums measured requests across parallel conversations. Skipped calls cost zero provider time. The ledger also includes local evidence checks, database work and reopening. Policies reuse some measurements. Do not add their costs together. <a href="continuity.csv">CSV data</a></p>
</main><script>
const groups=${JSON.stringify(data)},el=id=>document.getElementById(id),colors={history:'#6ab6ff',rolling:'#f8b469',edits:'#7de2c2',field:'#c8b2ff',ledger:'#ed90be',combined:'#fded90',focused:'#ff8278',plainRetain:'#c8b2ff',definitions:'#f8b469',retain:'#7de2c2',routed:'#ed90be',routedRetain:'#fded90',periodic:'#7de2c2'},fmt=x=>x.toLocaleString('en-US',{maximumFractionDigits:0}),turn=el('turn'),metric=el('metric')
let g,highlight=null
function select(i){
g=groups[i];highlight=null
Array.from(el('tabs').children).forEach((b,j)=>b.setAttribute('aria-pressed',String(i===j)))
el('subtitle').textContent=g.subtitle
turn.max=g.policies[0].series.length;turn.value=turn.max
el('caveat').textContent=i===4?'Known service uses the annotated active service on each turn. Use these results only for hosts that can supply equivalent routing metadata. No service values were provided.':i===2?'Lengths differ. Completed conversations keep their accumulated counts. UNKNOWN is correct until a field first appears. See the research note for accuracy once all three values are known.':'The conversations are scripted with shared event structures. Owner identity is supplied by the study. Terminal accuracy is separate from cumulative accuracy.'
draw()
}
const label=(p,j)=>'<i style="background:'+colors[p.key]+'"></i>'+p.name
function draw(){
const n=Number(turn.value),m=metric.selectedIndex,steps=Number(turn.max)
const yval=r=>[100*r.correct/r.turns,100*r.fieldsCorrect/r.fields,r.input+r.output,r.totalMs/1000,r.totalMs/(1000*r.turns)][m]
const limit=m<2?100:Math.max(...g.policies.flatMap(p=>p.series.map(yval)))*1.05||1
const x=i=>82+838*i/(steps-1),y=v=>265-242*v/limit
let svg=''
for(let i=0;i<=4;i++){const v=limit*i/4;svg+='<path d="M82 '+y(v)+'H920" stroke="#394d5d"/><text x="74" text-anchor="end" y="'+(y(v)+5)+'">'+(limit<10?v.toFixed(2):fmt(v))+'</text>'}
for(const i of [0,1,2,3,4].map(x=>Math.round((steps-1)*x/4)))svg+='<text x="'+x(i)+'" text-anchor="middle" y="292">'+(i+1)+'</text>'
svg+='<path d="M'+x(n-1)+' 17V265" stroke="#b5c4d4" stroke-dasharray="4 5"/>'
g.policies.forEach((p,j)=>{svg+='<polyline opacity="'+(highlight&&highlight!==p.key ? 0.14 : 1)+'" fill="none" stroke-width="2.7" stroke="'+colors[p.key]+'" points="'+p.series.map((r,i)=>x(i)+','+y(yval(r))).join(' ')+'"/><circle stroke="#101921" fill="'+colors[p.key]+'" cx="'+x(n-1)+'" cy="'+y(yval(p.series[n-1]))+'" r="5"/>'})
el('plot').innerHTML=svg
el('legend').innerHTML=g.policies.map((p,j)=>'<button class="line" data-key="'+p.key+'" aria-pressed="'+(highlight===p.key)+'">'+label(p,j)+' &nbsp;'+yval(p.series[n-1]).toLocaleString('en-US',{maximumFractionDigits:2})+'</button>').join('')
el('at').textContent='Through turn '+n
el('heading').textContent='Cumulative results through turn '+n
const tr=items=>'<tr>'+items.map(v=>'<td>'+v+'</td>').join('')+'</tr>'
el('results').innerHTML=g.policies.map((p,j)=>{const r=p.series[n-1];return tr([label(p,j),r.correct+' / '+r.turns,(100*r.correct/r.turns).toFixed(1)+'%',r.calls,fmt(r.input+r.output),(r.totalMs/1000).toFixed(1),(r.totalMs/r.turns/1000).toFixed(2),(r.p95Ms/1000).toFixed(2)])}).join('')
el('terminal').innerHTML=g.policies.map((p,j)=>tr([label(p,j),p.terminal.correct+' / '+p.terminal.turns,p.perfect+' / '+p.terminal.turns])).join('')
}
groups.forEach((g,i)=>{const b=document.createElement('button');b.textContent=g.title;b.onclick=()=>select(i);el('tabs').append(b)})
el('plot').onpointermove=e=>{const r=el('plot').getBoundingClientRect();turn.value=1+Math.round(((e.clientX-r.left)*940/r.width-82)/838*(turn.max-1));draw()}
el('legend').onclick=e=>{const key=e.target.closest('button')?.dataset.key;if(key){highlight=highlight===key?null:key;draw();el('legend').querySelector('[data-key="'+key+'"]').focus({preventScroll:true})}}
turn.oninput=metric.onchange=draw;el('reset').onclick=()=>{turn.value=turn.max;draw()};select(0)
</script></html>`;
writeFileSync(join(dir, 'continuity.html'), html, { mode: 0o600 });
