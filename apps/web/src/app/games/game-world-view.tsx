"use client";
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { moveWorldPlayer, type GameWorld } from "@cosmora/contracts/game-project-v2";
import styles from "./game-source.module.css";

export function GameWorldView({ world }: { world: GameWorld }) {
  const host = useRef<HTMLDivElement>(null),
    input = useRef(new Set<string>()),
    pos = useRef({ ...world.player }),
    won = useRef(false);
  const [restart, setRestart] = useState(0),
    [finished, setFinished] = useState(false),
    [fallback, setFallback] = useState(false),
    [position, setPosition] = useState(world.player);
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    input.current.clear();
    pos.current = { ...world.player };
    won.current = false;
    setFinished(false);
    setPosition({ ...world.player });
    setFallback(false);
    let frame = 0,
      last = 0,
      display = 0,
      render: (p: { x: number; z: number }) => void,
      dispose = () => {};
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#101722");
    const camera = new THREE.PerspectiveCamera(52, 800 / 500, 0.1, 80);
    const geos: THREE.BufferGeometry[] = [],
      mats: THREE.Material[] = [];
    let renderer: THREE.WebGLRenderer | undefined;
    const box = (
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      color: string
    ) => {
      const g = new THREE.BoxGeometry(w, h, d),
        m = new THREE.MeshStandardMaterial({ color });
      geos.push(g);
      mats.push(m);
      const mesh = new THREE.Mesh(g, m);
      mesh.position.set(x, y, z);
      scene.add(mesh);
      return mesh;
    };
    const clean = () => {
      renderer?.dispose();
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
      node.replaceChildren();
    };
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setSize(800, 500, false);
      renderer.setPixelRatio(1);
      renderer.domElement.setAttribute("aria-label", "Игровая 3D-сцена");
      node.append(renderer.domElement);
      box(19, 0.12, 19, 0, -0.08, 0, world.floor);
      for (const o of world.obstacles)
        box(o.width, o.height, o.depth, o.x, o.height / 2, o.z, o.color);
      box(0.8, 0.12, 0.8, world.goal.x, 0.08, world.goal.z, "#86efac");
      const player = box(0.58, 0.8, 0.58, world.player.x, 0.4, world.player.z, "#f8d36a");
      scene.add(new THREE.AmbientLight("#ffffff", 1.3));
      const light = new THREE.DirectionalLight("#ffffff", 2);
      light.position.set(5, 12, 8);
      scene.add(light);
      render = (p) => {
        player.position.set(p.x, 0.4, p.z);
        camera.position.set(p.x + 5, 9, p.z + 10);
        camera.lookAt(p.x, 0, p.z);
        renderer!.render(scene, camera);
      };
      dispose = clean;
    } catch {
      clean();
      setFallback(true);
      const canvas = document.createElement("canvas");
      canvas.width = 800;
      canvas.height = 500;
      canvas.setAttribute("aria-label", "Резервная карта игры");
      node.append(canvas);
      const ctx = canvas.getContext("2d");
      render = (p) => {
        if (!ctx) return;
        ctx.fillStyle = "#101722";
        ctx.fillRect(0, 0, 800, 500);
        const s = 25,
          ox = 400,
          oz = 250;
        ctx.fillStyle = world.floor;
        ctx.fillRect(ox - 9.5 * s, oz - 9.5 * s, 19 * s, 19 * s);
        for (const o of world.obstacles) {
          ctx.fillStyle = o.color;
          ctx.fillRect(
            ox + (o.x - o.width / 2) * s,
            oz + (o.z - o.depth / 2) * s,
            o.width * s,
            o.depth * s
          );
        }
        ctx.fillStyle = "#86efac";
        ctx.fillRect(ox + world.goal.x * s - 10, oz + world.goal.z * s - 10, 20, 20);
        ctx.fillStyle = "#f8d36a";
        ctx.beginPath();
        ctx.arc(ox + p.x * s, oz + p.z * s, 8, 0, Math.PI * 2);
        ctx.fill();
      };
      dispose = () => node.replaceChildren();
    }
    const tick = (now: number) => {
      const dt = last ? (now - last) / 1000 : 0;
      last = now;
      if (!won.current) {
        const keys = input.current;
        const dx =
            Number(keys.has("d") || keys.has("arrowright")) -
            Number(keys.has("a") || keys.has("arrowleft")),
          dz =
            Number(keys.has("s") || keys.has("arrowdown")) -
            Number(keys.has("w") || keys.has("arrowup"));
        pos.current = moveWorldPlayer(world, pos.current, dx, dz, dt);
        if (Math.hypot(pos.current.x - world.goal.x, pos.current.z - world.goal.z) < 0.65) {
          won.current = true;
          setFinished(true);
        }
      }
      render(pos.current);
      if (now - display > 150) {
        display = now;
        setPosition({ ...pos.current });
      }
      if (!won.current) frame = requestAnimationFrame(tick);
    };
    const resetInput = () => input.current.clear();
    window.addEventListener("blur", resetInput);
    document.addEventListener("visibilitychange", resetInput);
    frame = requestAnimationFrame(tick);
    return () => {
      window.removeEventListener("blur", resetInput);
      document.removeEventListener("visibilitychange", resetInput);
      cancelAnimationFrame(frame);
      dispose();
      input.current.clear();
    };
  }, [world, restart]);
  return (
    <section
      className={styles.playWorld}
      aria-label="Игровая 3D-среда"
      tabIndex={0}
      onKeyDown={(e) => {
        const key = e.key.toLowerCase();
        if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(key)) {
          e.preventDefault();
          input.current.add(key);
        }
      }}
      onKeyUp={(e) => input.current.delete(e.key.toLowerCase())}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) input.current.clear();
      }}
    >
      <div ref={host} />
      <p role="status">
        {finished
          ? "Цель достигнута!"
          : fallback
            ? "WebGL недоступен — резервная 2D-карта."
            : "Дойдите до зелёной цели. WASD / стрелки."}{" "}
        · x {position.x.toFixed(1)} / z {position.z.toFixed(1)}
      </p>
      <div className={styles.tabs}>
        {[
          ["w", "↑"],
          ["a", "←"],
          ["s", "↓"],
          ["d", "→"]
        ].map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-label={"Движение " + label}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              input.current.add(key!);
            }}
            onPointerUp={() => input.current.delete(key!)}
            onPointerCancel={() => input.current.delete(key!)}
            onLostPointerCapture={() => input.current.delete(key!)}
            style={{ touchAction: "none" }}
          >
            {label}
          </button>
        ))}
        <button type="button" onClick={() => setRestart((n) => n + 1)}>
          Начать заново
        </button>
      </div>
      <small>
        Доверенная симуляция: ограниченное движение и AABB-коллизии; game.js не выполняется в 3D.
      </small>
    </section>
  );
}
