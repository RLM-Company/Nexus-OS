import type { GameWorld } from "@cosmora/contracts/game-project-v2";
/** Self-contained local fallback; uses the same fixed movement rules, not user JS. */
export function createOfflineWorldDocument(world: GameWorld, title: string): string {
  const doc = document.implementation.createHTMLDocument(title);
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const meta = doc.createElement("meta");
  meta.httpEquiv = "Content-Security-Policy";
  meta.content =
    "default-src 'none'; script-src 'nonce-" +
    nonce +
    "'; style-src 'unsafe-inline'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  doc.head.prepend(meta);
  const viewport = doc.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width,initial-scale=1";
  doc.head.append(viewport);
  const heading = doc.createElement("h1");
  heading.textContent = title;
  doc.body.append(heading);
  doc.body.insertAdjacentHTML(
    "beforeend",
    '<p>Автономная 2D-карта 3D-мира. WASD / стрелки. Дойдите до зелёной цели.</p><canvas id="field" width="800" height="500" tabindex="0" style="width:100%;max-width:800px"></canvas><p id="status" role="status"></p><button id="restart">Начать заново</button>'
  );
  const data = JSON.stringify(world).replace(
    /[<>&]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")
  );
  const js = `"use strict";const w=${data};let p={...w.player},win=false,last=0;const keys=new Set(),c=document.getElementById("field"),g=c.getContext("2d");function free(x,z){return Math.abs(x)<=9.18&&Math.abs(z)<=9.18&&!w.obstacles.some(o=>Math.abs(x-o.x)<o.width/2+.32&&Math.abs(z-o.z)<o.depth/2+.32)}function tick(t){const dt=Math.max(0,Math.min(.05,last?(t-last)/1000:0));last=t;if(!win){const dx=Number(keys.has("d")||keys.has("arrowright"))-Number(keys.has("a")||keys.has("arrowleft")),dz=Number(keys.has("s")||keys.has("arrowdown"))-Number(keys.has("w")||keys.has("arrowup")),v=dt*w.speed/Math.max(1,Math.hypot(dx,dz));if(free(p.x+dx*v,p.z))p.x+=dx*v;if(free(p.x,p.z+dz*v))p.z+=dz*v;if(Math.hypot(p.x-w.goal.x,p.z-w.goal.z)<.65)win=true}g.fillStyle="#101722";g.fillRect(0,0,800,500);const s=25,X=x=>400+x*s,Z=z=>250+z*s;g.fillStyle=w.floor;g.fillRect(X(-9.5),Z(-9.5),475,475);for(const o of w.obstacles){g.fillStyle=o.color;g.fillRect(X(o.x-o.width/2),Z(o.z-o.depth/2),o.width*s,o.depth*s)}g.fillStyle="#86efac";g.fillRect(X(w.goal.x)-10,Z(w.goal.z)-10,20,20);g.fillStyle="#f8d36a";g.beginPath();g.arc(X(p.x),Z(p.z),8,0,Math.PI*2);g.fill();document.getElementById("status").textContent=win?"Цель достигнута!":"Игра запущена";requestAnimationFrame(tick)}c.addEventListener("keydown",e=>{e.preventDefault();keys.add(e.key.toLowerCase())});c.addEventListener("keyup",e=>keys.delete(e.key.toLowerCase()));c.addEventListener("blur",()=>keys.clear());document.getElementById("restart").onclick=()=>{p={...w.player};win=false;keys.clear();c.focus()};c.focus();requestAnimationFrame(tick);`;
  return (
    "<!doctype html>" +
    doc.documentElement.outerHTML.replace(
      "</body></html>",
      () => '<script nonce="' + nonce + '">' + js + "</script></body></html>"
    )
  );
}
