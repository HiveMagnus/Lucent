// Produce a standalone replay only from a finished, successful synthetic stack check.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const lines = readFileSync(0, 'utf8').split('\n');
const rows = lines.filter(l=>l.startsWith('DEMO ')).map(l=>JSON.parse(l.slice(5)));
assert.equal(rows.length,11);
assert.ok(lines.some(l=>l.startsWith('PASS: fresh Ardent conversations')));
assert.ok(lines.some(l=>l.startsWith('PASS: scoped evidence')));
const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const scenes = rows.map(({step,request,reply,room},i)=>{
 const state=room==='pending'?'Not saved yet':room==='den'?'Den':'No room saved';
 return `<article class="${room==='pending'?'pending':''}">
 <div class="chapter">STEP ${String(i+1).padStart(2,'0')} / 11</div>
 <h2>${escape(step)}</h2>
 <div class="owner"><b>You</b>${escape(request)}</div>
 <div class="reply"><b>Ardent</b>${escape(reply)}</div>
 <div class="status"><span>Saved for next time</span><strong>${state}</strong></div></article>`;
});
console.log(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Just this once · Ardent</title>
<style>
*{box-sizing:border-box}body{background:#f4f0e6;color:#172f30;font:17px/1.45 system-ui,sans-serif;margin:0}main{max-width:860px;margin:4vh auto;padding:20px}
header{display:flex;align-items:center;gap:25px;margin-bottom:24px}h1,h2{font-family:Georgia,serif;font-weight:normal;line-height:1.08;margin:0}h1{font-size:clamp(38px,6vw,68px);letter-spacing:-.04em}
header p{margin:8px 0 0} .disc{flex:0 0 94px;height:94px;border-radius:50%;background:radial-gradient(circle,#f4f0e6 4%,#d85d31 5% 32%,transparent 33%),repeating-radial-gradient(circle,#152c2c 0 2px,#3d4e4d 3px 4px)}
section{background:white;border:1px solid #d5d3c9;border-radius:22px;overflow:hidden}
article{padding:30px 36px 18px}article[hidden]{display:none}.chapter,b{font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;display:block;margin-bottom:6px;color:#48635e}
h2{font-size:clamp(26px,4vw,39px);margin-bottom:24px}
.owner,.reply{max-width:90%;width:fit-content;padding:13px 20px;border-radius:17px;margin-bottom:15px}
.owner{margin-left:auto;background:#e9edef;border-bottom-right-radius:3px}.reply{background:#164740;color:white;border-bottom-left-radius:3px}.reply b{color:#b5e2cd}
.status{display:flex;justify-content:space-between;align-items:center;gap:8px;border-top:1px solid #d5d3c9;padding-top:19px;margin-top:26px;font-size:16px}
strong{color:#145749;background:#dff1e7;padding:5px 14px;border-radius:24px}.pending strong{color:#8c380d;background:#ffe6c8}
nav[hidden]{display:none}nav{padding:8px 36px 25px;display:flex;gap:12px;align-items:center}button{color:#173f39;border:1px solid #8ba49e;background:white;font:600 15px system-ui;border-radius:24px;padding:12px 20px;cursor:pointer}button:disabled{opacity:.4;cursor:default}#next{margin-left:auto;background:#173f39;color:white}#all{border:0;text-decoration:underline}
aside{font-size:14px;color:#455e59;margin:18px 5px}aside p{margin:6px 0}
@media(max-width:560px){main{margin:0 auto;padding:14px}.disc{height:58px;flex-basis:58px}header{gap:14px}header p{font-size:15px}article,nav{padding:18px}button{padding:11px 14px;font-size:14px}nav{gap:4px}.status{font-size:14px}.owner,.reply{max-width:97%}}
@media print{nav{display:none}article[hidden]{display:block}article{break-inside:avoid;padding:12px 10px}main{margin:0;padding:0}h1{font-size:32px}h2{font-size:20px;margin-bottom:8px}header{margin:0 0 8px}.disc{display:none}.owner,.reply{padding:6px 12px;margin-bottom:4px;font-size:14px}.status{margin-top:8px;padding-top:6px;font-size:14px}section{border:none}body,.reply,.reply b{background:white;color:black}article:nth-child(4),article:nth-child(8){break-before:page}aside{font-size:12px}}
</style><main><header><div class="disc" aria-hidden="true"></div><div><h1>Just this once</h1><p>Jazz on the patio tonight. Where will it play next time?</p></div></header>
<section><div aria-live="polite" id="scenes">${scenes.join('\n')}</div>
<nav hidden><button id="back">Back</button><button id="all">Show all</button><button id="next">Next →</button></nav></section>
<aside><p>“Tonight” lasts until the conversation ends or the day changes. A new conversation uses your saved choice. Withdrawing it makes Ardent ask again.</p>
<p>Replay of a disposable Ardent test using Lucent and HiveMem. The owner actions are scripted. Each reply was checked in the conversation. No music or real settings are controlled here.</p></aside></main>
<script>
const slides=[...document.querySelectorAll('article')],back=document.querySelector('#back'),next=document.querySelector('#next'),all=document.querySelector('#all');
let active=0,expanded=false;
function draw(){
 slides.forEach((s,i)=>s.hidden=!expanded&&i!==active);
 back.disabled=!active||expanded;next.disabled=expanded;
 next.textContent=active===slides.length-1?'Replay':'Next →';
 all.textContent=expanded?'One step':'Show all';
}
back.onclick=()=>{active--;draw()};next.onclick=()=>{active=(active+1)%slides.length;draw()};
all.onclick=()=>{expanded=!expanded;draw();document.querySelector('main').scrollIntoView()};
document.querySelector('nav').hidden=false;
document.addEventListener('keydown',e=>{if(e.key==='ArrowRight')next.click();if(e.key==='ArrowLeft')back.click()});draw();
</script></html>`);
