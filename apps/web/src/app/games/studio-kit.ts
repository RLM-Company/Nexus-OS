import { zipSync, strToU8 } from "fflate";
const main = `import * as T from "three";
import {OBJLoader} from "three/addons/loaders/OBJLoader.js";
import world from "./world.json";
const scene=new T.Scene(), camera=new T.PerspectiveCamera(65,1,.05,160);
scene.background=new T.Color(world.night?0x17223f:0xc9e3ed);
scene.fog=new T.FogExp2(scene.background,0.023);
const renderer=new T.WebGLRenderer({antialias:true});
renderer.setPixelRatio(Math.min(2,devicePixelRatio));
renderer.shadowMap.enabled=true;
document.body.append(renderer.domElement);
function resize(){camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight)}
resize();window.addEventListener("resize",resize);
scene.add(new T.HemisphereLight(0xfffafa,0x535575,world.night?.6:1.75));
const sun=new T.DirectionalLight(world.night?0xb7caff:0xffe6c6,world.night?1.1:2.4);
sun.position.set(15,26,10);sun.castShadow=true;
Object.assign(sun.shadow.camera,{left:-36,right:36,top:36,bottom:-36,far:90});sun.shadow.camera.updateProjectionMatrix();sun.shadow.mapSize.set(2048,2048);scene.add(sun);
const walls=[];
function box(x,y,z,w,h,d,color,solid=true){
 const mesh=new T.Mesh(new T.BoxGeometry(w,h,d),new T.MeshStandardMaterial({color}));
 mesh.position.set(x,y,z);mesh.receiveShadow=mesh.castShadow=true;scene.add(mesh);
 if(solid)walls.push(new T.Box3().setFromObject(mesh).expandByScalar(.35));return mesh;
}
box(0,-.25,0,60,.5,60,0x688982,false);
box(0,.01,0,4,.02,60,0xd4cabc,false);
for(const [x,z,width,depth,height] of world.blocks)box(x,height/2,z,width,height,depth,world.accent);
if(world.model)new OBJLoader().load("./model.obj",obj=>{
 const bounds=new T.Box3().setFromObject(obj),size=bounds.getSize(new T.Vector3());
 const scale=3/Math.max(.001,size.x,size.y,size.z);
 obj.scale.setScalar(scale);obj.position.copy(bounds.getCenter(new T.Vector3())).multiplyScalar(-scale);
 obj.position.y+=size.y*scale/2;obj.position.z-=6;
 obj.traverse(m=>{if(m.isMesh){m.castShadow=true;m.material.side=T.DoubleSide}});
 scene.add(obj);walls.push(new T.Box3().setFromObject(obj).expandByScalar(.35))
});
const player=new T.Mesh(new T.CapsuleGeometry(.32,1),new T.MeshStandardMaterial({color:0xffb875}));
player.position.set(0,.82,8);player.castShadow=true;player.visible=world.third;scene.add(player);
const keys=new Set();let yaw=0,pitch=0;
window.onkeydown=e=>keys.add(e.code);window.onkeyup=e=>keys.delete(e.code);window.onblur=()=>keys.clear();
renderer.domElement.onclick=()=>renderer.domElement.requestPointerLock();
document.onmousemove=e=>{if(document.pointerLockElement){yaw-=e.movementX*.002;pitch=T.MathUtils.clamp(pitch-e.movementY*.002,-1.1,1.1)}};
let prev=performance.now();
renderer.setAnimationLoop(now=>{
 const dt=Math.max(0,Math.min(.05,(now-prev)/1000));prev=now;
 const delta=new T.Vector3(Number(keys.has("KeyD"))-Number(keys.has("KeyA")),0,Number(keys.has("KeyS"))-Number(keys.has("KeyW"))).normalize().multiplyScalar(dt*(keys.has("ShiftLeft")?8:4)).applyAxisAngle(new T.Vector3(0,1,0),yaw);
 for(const axis of ["x","z"]){const next=player.position.clone();next[axis]+=delta[axis];if(Math.abs(next[axis])<29.5&&!walls.some(b=>b.containsPoint(next)))player.position.copy(next)}
 camera.rotation.set(pitch,yaw,0,"YXZ");camera.position.copy(player.position);camera.position.y+=.75;
 if(world.third)camera.position.add(new T.Vector3(0,1,4).applyQuaternion(camera.quaternion));
 renderer.render(scene,camera)
});`;
export function makeStarter(
  brief: string,
  accent: string,
  third: boolean,
  night: boolean,
  model?: string
) {
  const world = {
    accent,
    third,
    night,
    model: !!model,
    blocks: Array.from({ length: 16 }, (_, i) => [
      (i % 2 ? 1 : -1) * (5 + (i % 3)),
      Math.floor(i / 2) * 7 - 24,
      4,
      4,
      2 + (i % 5)
    ])
  };
  return zipSync({
    "package.json": strToU8(
      JSON.stringify(
        {
          name: "kosmora-world",
          private: true,
          type: "module",
          scripts: { dev: "vite", build: "vite build" },
          dependencies: { three: "0.187.0" },
          devDependencies: { vite: "^7.0.0" }
        },
        null,
        2
      )
    ),
    "index.html": strToU8(
      '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Kosmora 3D</title><body style="margin:0;overflow:hidden"><script type="module" src="./main.js"></script></body></html>'
    ),
    "world.json": strToU8(JSON.stringify(world, null, 2)),
    "main.js": strToU8(main),
    "BRIEF.txt": strToU8(brief),
    "README.md": strToU8(
      "# Kosmora 3D\n\nСтартовая сцена Three.js. Нужны Node.js 22.12+ и WebGL 2. Выполните npm install и npm run dev в папке проекта. Сборка — npm run build.\n\nКлик захватывает мышь, Esc освобождает. WASD — движение, Shift — бег. В world.json блоки описаны как [x, z, ширина, глубина, высота]. Логика в main.js. BRIEF.txt содержит план для дальнейшей разработки."
    ),
    ...(model ? { "public/model.obj": strToU8(model) } : {})
  });
}
