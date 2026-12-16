"use client";
import { useEffect, useRef } from "react";
import { WorkspaceIcon } from "./workspace-icons";
import "./studio.css";
import "./atelier.css";
const tools = [
  ["files", "Файлы"],
  ["images", "Изображения"],
  ["research", "Исследования"],
  ["presentations", "Презентации"],
  ["sites", "Сайты"],
  ["games", "Игры"]
] as const;
type Tool = (typeof tools)[number][0];
export function StudioRibbon({ active, go }: { active: string; go: (tool: Tool) => void }) {
  const item = tools.find(([key]) => key === active);
  const rail = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = rail.current,
      button = nav?.querySelector("[aria-current]");
    if (!nav || !button) return;
    const edges = () => {
      nav.toggleAttribute("data-more-left", nav.scrollLeft > 1);
      nav.toggleAttribute(
        "data-more-right",
        nav.scrollWidth - nav.scrollLeft - nav.clientWidth > 1
      );
    };
    const center = () => {
      if (nav.scrollWidth > nav.clientWidth) {
        nav.scrollLeft +=
          button.getBoundingClientRect().left -
          nav.getBoundingClientRect().left -
          (nav.clientWidth - button.clientWidth) / 2;
      }
      edges();
    };
    center();
    nav.addEventListener("scroll", edges, { passive: true });
    const resize = new ResizeObserver(center);
    resize.observe(nav);
    resize.observe(button);
    return () => {
      resize.disconnect();
      nav.removeEventListener("scroll", edges);
    };
  }, [active]);
  if (!item) return null;
  return (
    <>
      <nav ref={rail} className="studio-switcher" aria-label="Инструменты Studio">
        {tools.map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-current={key === active ? "page" : undefined}
            onClick={() => go(key)}
          >
            <WorkspaceIcon name={key} />
            {label}
          </button>
        ))}
      </nav>
    </>
  );
}
