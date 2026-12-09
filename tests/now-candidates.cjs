'use strict';
// Verifies the candidate list and the adopt flow with a scripted /api/track/now
// response, so it does not depend on whether NetEase happens to have a window.
const fs=require('node:fs'), {spawn}=require('node:child_process'), http=require('node:http');
const PORT=9417, LOG='/tmp/candmock.log';
fs.writeFileSync(LOG,'');
const log=(...p)=>fs.appendFileSync(LOG,p.join(' ')+'\n');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const chrome=spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
 `--remote-debugging-port=${PORT}`,'--headless=new','--no-sandbox','--autoplay-policy=no-user-gesture-required',
 '--disable-gpu','--no-first-run',`--user-data-dir=/tmp/puppy-candmock`,'about:blank'],{stdio:'ignore'});
const getJSON=p=>new Promise((res,rej)=>{http.get({host:'127.0.0.1',port:PORT,path:p},r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>{try{res(JSON.parse(b))}catch(e){rej(e)}})}).on('error',rej)});
(async()=>{
 let page; for(let i=0;i<40;i++){try{const l=await getJSON('/json');page=l.find(x=>x.type==='page');if(page?.webSocketDebuggerUrl)break}catch{}await wait(250)}
 const ws=new WebSocket(page.webSocketDebuggerUrl);
 await new Promise((res,rej)=>{ws.addEventListener('open',res,{once:true});ws.addEventListener('error',()=>rej(new Error('x')),{once:true})});
 let id=1;const pend=new Map();const errs=[];
 ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}
  if(m.method==='Runtime.exceptionThrown')errs.push(m.params.exceptionDetails.exception?.description??'e')});
 const send=(method,params={})=>new Promise((res,rej)=>{const i=id++;const t=setTimeout(()=>rej(new Error('timeout '+method)),40000);pend.set(i,m=>{clearTimeout(t);res(m)});ws.send(JSON.stringify({id:i,method,params}))});
 const ev=async x=>{const r=await send('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true});if(r.result?.exceptionDetails)return {error:r.result.exceptionDetails.exception?.description};return r.result?.result?.value};
 // Script the player: Crossroads 6:08, then serve the real resolver endpoints.
 await send('Page.addScriptToEvaluateOnNewDocument',{source:`
   const realFetch = window.fetch.bind(window);
   window.fetch = (input, init) => {
     const url = typeof input === 'string' ? input : input.url;
     if (url.includes('/api/track/now')) {
       return Promise.resolve(new Response(JSON.stringify({
         pid: 1, player: 'NetEase Music', source: 'accessibility', state: 'playing',
         title: 'Crossroads', artist: 'Eric Clapton', duration: '06:08', elapsed: '00:38',
         album: '', domClasses: ''
       }), {status: 200, headers: {'Content-Type': 'application/json'}}));
     }
     // The preview fetch would hit Apple's CDN; let it fail quietly.
     if (url.includes('audio-ssl.itunes.apple.com')) return Promise.reject(new Error('offline'));
     return realFetch(input, init);
   };
 `});
 await send('Runtime.enable'); await send('Page.enable');
 await send('Page.navigate',{url:'http://127.0.0.1:8769/solo-lab.html'});
 await wait(2000);
 await wait(9000);
 log('--- card ---');
 log(await ev(`JSON.stringify({
   title: document.getElementById('now-title').textContent,
   badge: document.getElementById('now-confidence').textContent,
   level: document.getElementById('now-confidence').dataset.level,
   bpm: document.getElementById('now-bpm').textContent,
   src: document.getElementById('now-source').textContent,
   status: document.getElementById('now-status').textContent,
   shown: !document.getElementById('now-candidates').hidden,
   heading: document.getElementById('now-candidates-heading').textContent,
   count: document.getElementById('now-candidate-list').children.length,
 })`));
 log('--- candidates ---');
 log(await ev(`JSON.stringify([...document.querySelectorAll('#now-candidate-list li')].map(li => li.querySelector('.name').textContent + ' | ' + li.querySelector('.facts').textContent))`));
 log('--- adopt closest to 6:08 ---');
 log(await ev(`(async () => {
   const list = [...document.querySelectorAll('#now-candidate-list li')];
   if (!list.length) return 'no candidates';
   let best = null, bestDelta = Infinity;
   for (const li of list) {
     const m = /(\\d+):(\\d\\d)/.exec(li.querySelector('.facts').textContent);
     if (!m) continue;
     const d = Math.abs(Number(m[1])*60 + Number(m[2]) - 368);
     if (d < bestDelta) { bestDelta = d; best = li; }
   }
   if (!best) return 'no parseable candidate';
   const label = best.querySelector('.name').textContent;
   best.querySelector('button').click();
   await new Promise(r => setTimeout(r, 6000));
   return JSON.stringify({
     picked: label,
     title: document.getElementById('now-title').textContent,
     bpm: document.getElementById('now-bpm').textContent,
     src: document.getElementById('now-source').textContent,
     badge: document.getElementById('now-confidence').textContent,
     badgeLevel: document.getElementById('now-confidence').dataset.level,
     status: document.getElementById('now-status').textContent,
     hidden: document.getElementById('now-candidates').hidden,
     pickedMark: best.querySelector('button').dataset.picked,
   });
 })()`));
 log('errors: '+(errs.length?errs.join(' | '):'none'));
 ws.close(); chrome.kill('SIGKILL'); process.exitCode=0;
})().catch(e=>{log('FAIL',e.message);chrome.kill('SIGKILL');process.exitCode=1});
