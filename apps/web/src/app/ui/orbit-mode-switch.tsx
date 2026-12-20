"use client";
import { useLayoutEffect, useRef, useState } from "react";

export function OrbitModeSwitch({
  mode,
  onChange
}: {
  mode: "kosmora" | "work";
  onChange: (mode: "kosmora" | "work") => void;
}) {
  const previous = useRef(mode);
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 4, width: 78, x: 0 });
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const hero = root.closest(".workspace")?.querySelector(".hero");
    if (
      previous.current !== mode &&
      hero &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches &&
      !document.documentElement.matches("[data-still=true],[data-adaptive-motion=reduced]")
    ) {
      const direction = mode === "work" ? 1 : -1;
      hero
        .querySelector(".orbit-pet")
        ?.animate(
          [
            { transform: "none" },
            { transform: "translateY(-8px) rotate(" + direction * 11 + "deg)" },
            { transform: "none" }
          ],
          { duration: 570, easing: "ease-in-out" }
        );
    }
    previous.current = mode;
    const measure = () => {
      const active = root.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      const first = root.querySelector<HTMLButtonElement>("button");
      if (active && first)
        setPosition({
          left: first.offsetLeft,
          width: active.offsetWidth,
          x: active.offsetLeft - first.offsetLeft
        });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [mode]);
  return (
    <div className="chat-mode-switch" ref={ref} role="group" aria-label="Режим нового чата">
      <span
        className="orbit-mode-indicator"
        aria-hidden="true"
        style={{
          left: position.left,
          width: position.width,
          transform: `translateX(${position.x}px)`
        }}
      />
      <button type="button" aria-pressed={mode === "kosmora"} onClick={() => onChange("kosmora")}>
        Kosmora AI
      </button>
      <button type="button" aria-pressed={mode === "work"} onClick={() => onChange("work")}>
        Work
      </button>
    </div>
  );
}
