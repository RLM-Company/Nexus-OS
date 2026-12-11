import { parseGameProject, type GameProject } from "@cosmora/contracts/game-project";
import { staticSiteDocument } from "../sites/site-preview";
import type { GameProjectV2 } from "@cosmora/contracts/game-project-v2";
import { createOfflineWorldDocument } from "./game-world-offline";
import { createObjSceneDocument, gameProjectResources } from "./game-project-v2-preview";

// Only this fixed program executes in the iframe. Project JavaScript executes in a worker,
// which has no DOM/navigation/cookies and inherits the frame's network-denying CSP.
export const GAME_SOURCE_RUNTIME = String.raw`
const data = JSON.parse(document.getElementById('project-data').textContent);
const canvas = document.getElementById('game-stage');
let worker = null, stage = canvas, frame = 0, last = 0, sentAt = 0, waiting = false, timer = 0;
let ready = false, messages = 0, activeAt = 0, messageWindow = 0, windowMessages = 0;
const status = document.getElementById('game-status');
const log = document.getElementById('game-log');
let audio=null,lastSound=0;
function stopSound(){if(audio){audio.pause();audio.removeAttribute('src');audio=null;}}
function playSound(name){if(!document.getElementById('game-audio').checked||typeof name!=='string'||name.length>80||performance.now()-lastSound<250)return;const asset=(data.assets||[]).find(a=>a.name===name&&a.media_type==='audio/wav'&&a.data_base64.length<=87384);if(!asset)return;lastSound=performance.now();stopSound();audio=new Audio('data:audio/wav;base64,'+asset.data_base64);audio.volume=.25;audio.play().catch(()=>report('Звук','Браузер заблокировал воспроизведение'));}
function report(kind, text) {
  if (log.childElementCount >= 100) log.firstElementChild.remove();
  const line = document.createElement('li'); line.textContent = kind + ': ' + String(text).slice(0,1000); log.append(line);
}
function diagnostic(text, workerLine) {
  try { parent.postMessage({type:'kosmora-game-diagnostic',source:'game.js',line:workerLine,text:String(text||'').slice(0,1000)},'*'); } catch(e) {}
}
function stop(message) {
  clearInterval(frame); clearInterval(timer); stopSound();
  if(worker) worker.terminate(); worker=null; waiting=false;
  status.textContent=message || 'Остановлено';
}
function tick() {
  if(!worker) return;
  const now=performance.now();
  if(waiting || document.hidden) { last=now; return; }
  const dt=last ? Math.min(.05,(now-last)/1000) : 0; last=now;
  waiting=true; sentAt=performance.now(); worker.postMessage({type:'frame',dt});
}
function start() {
  stop(); ready=false; messages=0; messageWindow=performance.now(); windowMessages=0; log.replaceChildren();
  if(!HTMLCanvasElement.prototype.transferControlToOffscreen) { status.textContent='Браузер не поддерживает запуск Canvas в Worker'; return; }
  const next=document.createElement('canvas'); next.id='game-stage'; next.width=800; next.height=500; next.tabIndex=0;
  next.setAttribute('aria-label','Игровое поле'); stage.replaceWith(next); stage=next;
  let url;
  try {
    url=URL.createObjectURL(new Blob([data.worker],{type:'text/javascript'}));
    worker=new Worker(url); URL.revokeObjectURL(url);
    const launched=worker;let pointerAt=0;
    worker.onerror=(event)=>{ if(worker!==launched)return; event.preventDefault(); report('Ошибка',event.message+' · строка '+event.lineno); diagnostic(event.message+' · строка '+event.lineno,event.lineno); stop('Ошибка в game.js'); };
    worker.onmessage=(event)=>{
      if(!worker || worker!==launched) return;
      const now=performance.now(); if(now-messageWindow>1000){messageWindow=now;windowMessages=0;}
      if(++windowMessages>240){stop('Слишком много сообщений от игрового кода');return;}
      if(++messages>200000) { stop('Достигнут предел сообщений запуска'); return; }
      const message=event.data;
      if(!message || typeof message !== 'object') return;
      if(message.type==='ready' && !ready) { ready=true;
        status.textContent='Игра запущена'; waiting=false; last=0;
        tick(); frame=setInterval(tick, 1000/60);
      }
      else if(message.type==='done' && ready && waiting) waiting=false;
      else if(message.type==='error') { report('Ошибка',message.text); diagnostic(message.text,message.worker_line); stop('Ошибка в game.js'); }
      else if(message.type==='log') report('Консоль',message.text);
      else if(message.type==='sound')playSound(message.name);
    };
    stage.addEventListener('keydown',event=>{ if(event.key==='Tab'||event.ctrlKey||event.metaKey||event.altKey)return; event.preventDefault(); if(!event.repeat)worker?.postMessage({type:'key',key:event.key.toLowerCase(),down:true}); });
    stage.addEventListener('keyup',event=>{ if(event.key==='Tab')return; event.preventDefault(); worker?.postMessage({type:'key',key:event.key.toLowerCase(),down:false}); });
    stage.addEventListener('blur',()=>worker?.postMessage({type:'reset-input'}));
    for(const name of ['pointerdown','pointermove','pointerup','pointercancel']) stage.addEventListener(name,event=>{
      if(name==='pointermove' && performance.now()-pointerAt<16)return;pointerAt=performance.now();
      if(name==='pointerdown') { stage.focus(); stage.setPointerCapture(event.pointerId); }
      const rect=stage.getBoundingClientRect(); worker?.postMessage({type:'pointer',x:(event.clientX-rect.left)*800/rect.width,y:(event.clientY-rect.top)*500/rect.height,down:name!=='pointercancel'&&name!=='pointerup'&&(event.buttons&1)!==0});
    });
    stage.addEventListener('lostpointercapture',()=>worker?.postMessage({type:'reset-input'}));
    const offscreen=stage.transferControlToOffscreen();
    waiting=true; sentAt=performance.now(); activeAt=sentAt;
    worker.postMessage({type:'init',canvas:offscreen,assets:data.assets,scenes:data.scenes},[offscreen]);
    timer=setInterval(()=>{ const now=performance.now(); if(waiting && now-sentAt>3000) stop('Код не отвечает: запуск остановлен'); else if(now-activeAt>600000) stop('Завершён 10-минутный запуск. Можно запустить снова.'); },500);
    stage.focus();
  } catch(error) { if(url) URL.revokeObjectURL(url); report('Ошибка',error.message); stop('Запуск недоступен'); }
}
document.getElementById('game-audio').addEventListener('change',event=>{if(!event.target.checked)stopSound();});
document.getElementById('game-start').addEventListener('click',start);
document.getElementById('game-stop').addEventListener('click',()=>stop());
document.addEventListener('visibilitychange',()=>{worker?.postMessage({type:'reset-input'});if(document.hidden)stopSound();});
window.addEventListener('blur',()=>worker?.postMessage({type:'reset-input'}));
window.addEventListener('pagehide',()=>stop());
if(data.autoStart) start();
`;

export function gameWorkerSource(code: string): string {
  return (
    String.raw`
let game;
const send = self.postMessage.bind(self);
let logged=0;
for(const level of ['log','info','warn','error']) console[level]=(...items)=>{
  if(logged++<100) send({type:'log',text:items.map(item=>String(item).slice(0,500)).join(' ').slice(0,1000)});
};
self.onmessage=async(event)=>{
  const message=event.data;
  try {
    if(message.type==='init') {
      const sprites=new Map();for(const asset of (message.assets||[])){if(!['image/png','image/jpeg','image/webp'].includes(asset.media_type))continue;try{const bytes=Uint8Array.from(atob(asset.data_base64),c=>c.charCodeAt(0));const image=await createImageBitmap(new Blob([bytes],{type:asset.media_type}));if(image.width<=2048&&image.height<=2048)sprites.set(asset.name,image);else image.close();}catch{}}
      const scenes=new Map((message.scenes||[]).map(s=>[s.id,Object.freeze({id:s.id,title:s.title,entities:Object.freeze((s.entities||[]).map(e=>Object.freeze({...e})))})]));
      game={canvas:message.canvas,ctx:message.canvas.getContext('2d'),keys:new Set(),pointer:{x:0,y:0,down:false},onUpdate:null,onKey:null,onPointer:null,getSprite:name=>sprites.get(name),getScene:id=>scenes.get(id),playSound:name=>{if(typeof name==="string"&&name.length<=80)send({type:"sound",name})}};
      (function(){
` +
    code +
    String.raw`
      })();
      send({type:'ready'});
    } else if(game && message.type==='frame') { if(typeof game.onUpdate==='function') game.onUpdate(message.dt); send({type:'done'}); }
    else if(game && message.type==='key') { if(message.down) game.keys.add(message.key); else game.keys.delete(message.key); game.onKey?.(message.key,message.down); }
    else if(game && message.type==='pointer') { Object.assign(game.pointer,{x:message.x,y:message.y,down:message.down}); game.onPointer?.(game.pointer); }
    else if(game && message.type==='reset-input') { game.keys.clear(); game.pointer.down=false; }
  } catch(error) { const stack=String(error?.stack || error); const m=/(?:blob:[^\s)]+|https?:\/\/[^\s)]+):(\d+):(\d+)/.exec(stack); send({type:'error',text:stack.slice(0,1000),worker_line:m?Number(m[1]):null}); self.close(); }
};
`
  );
}

/** Browser-only serializer: model HTML is inert/sanitized, CSS is a text node, JS stays worker data. */
export function createGameProjectHtml(
  project: GameProject,
  autoStart = false,
  v2?: GameProjectV2
): string {
  if (v2?.world) return createOfflineWorldDocument(v2.world, v2.title);
  if (v2?.launch.runtime === "web3d_sandbox") return createObjSceneDocument(v2);
  const parsed = parseGameProject(JSON.stringify(project));
  const file = (name: string) => parsed.files.find((item) => item.name === name)!.content;
  const doc = document.implementation.createHTMLDocument("Kosmora Games");
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const policy = document.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = `default-src 'none'; script-src 'nonce-${nonce}' blob:; worker-src blob:; style-src 'unsafe-inline'; img-src data:; media-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'`;
  doc.head.prepend(policy);
  const charset = document.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  doc.head.prepend(charset);
  const viewport = document.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width, initial-scale=1";
  doc.head.append(viewport);
  const style = document.createElement("style");
  style.textContent =
    `body{margin:0;padding:16px;font:14px system-ui;background:#fafafa;color:#171717}#game-stage{display:block;width:100%;max-width:800px;aspect-ratio:8/5;background:#fff;touch-action:none}button{padding:8px 12px;margin:0 8px 10px 0}#game-log{max-height:150px;overflow:auto;white-space:pre-wrap;word-break:break-word}` +
    file("styles.css");
  // CSS closing-tag text is escaped when the serialized HTML is reparsed.
  style.textContent = style.textContent.replace(/<\/style/gi, "<\\/style");
  doc.head.append(style);
  const source = new DOMParser().parseFromString(
    staticSiteDocument(file("scene.html")),
    "text/html"
  );
  // Prevent IDs from shadowing trusted controls. The scene is static instructions only.
  for (const node of source.body.querySelectorAll("[id]")) node.removeAttribute("id");
  const scene = document.createElement("section");
  scene.innerHTML = source.body.innerHTML;
  // User <style> content would share the trusted runtime document; all styling is in styles.css.
  for (const node of scene.querySelectorAll("style")) node.remove();
  doc.body.append(scene);
  if (v2) doc.body.append(gameProjectResources(doc, v2));
  const controls = document.createElement("div");
  controls.innerHTML =
    '<button id="game-start">Запустить заново</button><button id="game-stop">Остановить</button><label><input id="game-audio" type="checkbox"> Включить звуки</label><p id="game-status" role="status">Готово к запуску</p><canvas id="game-stage" width="800" height="500" tabindex="0" aria-label="Игровое поле"></canvas><ol id="game-log" aria-label="Консоль игры"></ol>';
  doc.body.append(controls);
  const data = document.createElement("script");
  data.type = "application/json";
  data.id = "project-data";
  data.textContent = JSON.stringify({
    worker: gameWorkerSource(file("game.js")),
    autoStart,
    assets: v2?.assets ?? [],
    scenes: v2?.scenes ?? []
  }).replace(
    /[<>&\u2028\u2029]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
  doc.body.append(data);
  // Browsers hide nonce attributes when a script is inserted into a document.
  // Serialize the trusted script explicitly so the exported CSP nonce stays intact.
  return (
    "<!doctype html>" +
    doc.documentElement.outerHTML.replace(
      /<\/body><\/html>$/,
      () => `<script nonce="${nonce}">${GAME_SOURCE_RUNTIME}</script></body></html>`
    )
  );
}
