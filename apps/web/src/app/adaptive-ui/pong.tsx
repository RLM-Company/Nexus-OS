"use client";
import { useEffect, useRef, useState } from "react";
import { WIDTH, HEIGHT, PADDLE, RADIUS, newPong, pongStep } from "./pong-engine";
export function Pong() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const state = useRef(newPong());
  const target = useRef(HEIGHT / 2);
  const [playing, setPlaying] = useState(false);
  const [score, setScore] = useState({ player: 0, opponent: 0 });
  const draw = () => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const s = state.current;
    ctx.fillStyle = "#151922";
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    ctx.strokeStyle = "#657083";
    ctx.setLineDash([6, 7]);
    ctx.beginPath();
    ctx.moveTo(WIDTH / 2, 0);
    ctx.lineTo(WIDTH / 2, HEIGHT);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#a5c7ff";
    ctx.fillRect(12, s.player - PADDLE / 2, 8, PADDLE);
    ctx.fillStyle = "#f1f3f5";
    ctx.fillRect(WIDTH - 20, s.opponent - PADDLE / 2, 8, PADDLE);
    ctx.beginPath();
    ctx.arc(s.x, s.y, RADIUS, 0, Math.PI * 2);
    ctx.fill();
  };
  useEffect(() => {
    draw();
    if (!playing) return;
    let frame = 0,
      last = 0;
    const update = (at: number) => {
      const old = state.current;
      state.current = pongStep(old, target.current, last ? (at - last) / 1000 : 0);
      last = at;
      const s = state.current;
      if (old.score !== s.score || old.opponentScore !== s.opponentScore)
        setScore({ player: s.score, opponent: s.opponentScore });
      draw();
      if (s.score >= 7 || s.opponentScore >= 7) {
        setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [playing]);
  return (
    <div>
      <p aria-live="polite">
        Вы {score.player} : {score.opponent} Компьютер
      </p>
      <canvas
        ref={canvas}
        width={WIDTH}
        height={HEIGHT}
        tabIndex={0}
        aria-label="Пинг-понг. Управление стрелками вверх и вниз, мышью или касанием."
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          target.current = ((event.clientY - box.top) / box.height) * HEIGHT;
        }}
        onPointerDown={(event) => {
          event.currentTarget.focus();
          const box = event.currentTarget.getBoundingClientRect();
          target.current = ((event.clientY - box.top) / box.height) * HEIGHT;
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            target.current += event.key === "ArrowUp" ? -18 : 18;
          }
        }}
      />
      <div className="adaptive-controls">
        <button
          type="button"
          onClick={() => {
            if (score.player >= 7 || score.opponent >= 7) {
              state.current = newPong();
              setScore({ player: 0, opponent: 0 });
            }
            setPlaying(!playing);
          }}
        >
          {playing ? "Пауза" : "Играть"}
        </button>
        <button
          type="button"
          onClick={() => {
            setPlaying(false);
            state.current = newPong();
            target.current = HEIGHT / 2;
            setScore({ player: 0, opponent: 0 });
            draw();
          }}
        >
          Заново
        </button>
      </div>
      <small>Первый до 7 очков. Игра работает локально.</small>
    </div>
  );
}
