"use client";
import { useEffect, useRef, useState } from "react";

export function OrbitModeSwitch({
  mode,
  onChange
}: {
  mode: "kosmora" | "work";
  onChange: (mode: "kosmora" | "work") => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 4, width: 78, x: 0 });
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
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
        Чат
      </button>
      <button type="button" aria-pressed={mode === "work"} onClick={() => onChange("work")}>
        Работа
      </button>
    </div>
  );
}
