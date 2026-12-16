"use client";
import { useEffect, useRef, type PointerEvent } from "react";
import { Companion } from "./companion";

const reactions = {
  leap: ["scale(1.13,.81)", "translateY(-32px) rotate(12deg)", "scale(1.07,.92)"],
  twirl: ["rotate(-20deg)", "rotate(190deg) scale(.8)", "rotate(368deg)"],
  laugh: ["rotate(-14deg)", "rotate(13deg) translateY(-10px)", "rotate(-10deg)", "rotate(6deg)"],
  peek: [
    "translateX(-16px) rotate(-17deg)",
    "translateX(15px) rotate(16deg)",
    "translateX(-4px) rotate(-4deg)"
  ],
  puff: ["scale(.8)", "scale(1.24)", "scale(.92)", "scale(1.06)"],
  love: ["scale(1.17)", "scale(.97)", "scale(1.15)", "scale(.98)"],
  comet: [
    "translate(-28px,6px) rotate(-18deg)",
    "translate(30px,-24px) rotate(28deg)",
    "translate(0,-6px)"
  ]
};
type Reaction = keyof typeof reactions;
const cycle: Reaction[] = ["leap", "peek", "laugh", "puff", "twirl"];
const moving = () =>
  !matchMedia("(prefers-reduced-motion: reduce)").matches &&
  !document.documentElement.matches('[data-still="true"],[data-adaptive-motion="reduced"]');
export function Pet() {
  const step = useRef(0),
    last = useRef(-Infinity),
    timer = useRef(0),
    suppress = useRef(false);
  const start = useRef<{ id: number; x: number; y: number; held: boolean; drag: boolean } | null>(
    null
  );
  const animation = useRef<Animation | null>(null);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      animation.current?.cancel();
    },
    []
  );
  function play(el: HTMLButtonElement, kind: Reaction) {
    el.dataset.play = kind;
    animation.current?.cancel();
    const body = el.querySelector("svg")!;
    const from = body.style.transform || "none";
    body.style.transform = "";
    const burst = el.querySelector<HTMLElement>(".pet-burst")!;
    burst.textContent =
      kind === "love" ? "♥" : kind === "comet" ? "✦  ✧  ✦" : kind === "laugh" ? "♪" : "✦";
    if (!moving()) {
      burst.animate([{ opacity: 1 }, { opacity: 0 }], 450);
      return;
    }
    const end = kind === "twirl" ? "rotate(360deg)" : "none";
    animation.current = body.animate(
      [from, ...reactions[kind], end].map((transform) => ({ transform, easing: "ease-in-out" })),
      { duration: kind === "twirl" ? 850 : 680 }
    );
    burst.animate(
      [
        { opacity: 0, transform: "scale(.4)" },
        { opacity: 1, transform: "translateY(-15px) scale(1.2)" },
        { opacity: 0, transform: "translateY(-40px) scale(.75)" }
      ],
      780
    );
  }
  function release(e: PointerEvent<HTMLButtonElement>, cancel = false) {
    const state = start.current;
    if (!state || e.pointerId !== state.id) return;
    clearTimeout(timer.current);
    start.current = null;
    const el = e.currentTarget;
    delete el.dataset.hold;
    if (cancel) {
      el.querySelector("svg")!.style.transform = "";
      return;
    }
    suppress.current = state.drag || state.held;
    if (state.drag) play(el, "comet");
    else if (state.held) play(el, "love");
  }
  return (
    <button
      type="button"
      className="orbit-pet"
      aria-label="Поиграть с питомцем"
      title="Нажми, удерживай или потяни"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        suppress.current = false;
        start.current = { id: e.pointerId, x: e.clientX, y: e.clientY, held: false, drag: false };
        timer.current = window.setTimeout(() => {
          if (start.current && !start.current.drag) {
            start.current.held = true;
            el.dataset.hold = "true";
          }
        }, 430);
      }}
      onPointerMove={(e) => {
        const el = e.currentTarget,
          r = el.getBoundingClientRect(),
          state = start.current;
        if (!moving()) return;
        if (state && state.id === e.pointerId) {
          const x = e.clientX - state.x,
            y = e.clientY - state.y;
          if (Math.hypot(x, y) > 9 || state.drag) {
            clearTimeout(timer.current);
            state.drag = true;
            delete el.dataset.hold;
            animation.current?.cancel();
            const f = Math.min(1, 48 / Math.max(1, Math.hypot(x, y)));
            el.querySelector("svg")!.style.transform =
              "translate(" + x * f + "px," + y * f + "px) rotate(" + x * f * 0.4 + "deg)";
            return;
          }
        }
        el.style.setProperty("--look-x", ((e.clientX - r.left) / r.width - 0.5) * 16 + "px");
        el.style.setProperty("--look-y", ((e.clientY - r.top) / r.height - 0.5) * 13 + "px");
      }}
      onPointerUp={(e) => release(e)}
      onPointerCancel={(e) => release(e, true)}
      onLostPointerCapture={(e) => release(e, true)}
      onPointerLeave={(e) => {
        e.currentTarget.style.removeProperty("--look-x");
        e.currentTarget.style.removeProperty("--look-y");
      }}
      onClick={(e) => {
        if (suppress.current && e.detail !== 0) {
          suppress.current = false;
          return;
        }
        const now = performance.now(),
          double = now - last.current < 310;
        last.current = double ? -Infinity : now;
        play(e.currentTarget, double ? "love" : cycle[step.current++ % cycle.length]!);
      }}
    >
      <Companion />
      <i aria-hidden="true">✦</i>
      <i aria-hidden="true">✧</i>
      <span className="pet-burst" aria-hidden="true" />
    </button>
  );
}
