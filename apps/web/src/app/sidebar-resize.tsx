"use client";
import { useCallback, useEffect, useRef, useState } from "react";
const MIN = 190,
  MAX = 420,
  DEFAULT = 244,
  KEY = "kosmora.sidebar.width.v1";
const bound = (width: number) =>
  Math.round(
    Math.min(
      Math.max(MIN, width),
      window.innerWidth <= 860 ? MAX : Math.min(MAX, Math.max(MIN, window.innerWidth - 520))
    )
  );
export function useSidebarCollapse() {
  const [collapsed, setCollapsed] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem("kosmora.sidebar.collapsed.v1") === "true");
    } catch {
      /* Local storage can be disabled. Keep the panel usable for this visit. */
    }
    setHydrated(true);
  }, []);
  useEffect(() => {
    if (hydrated)
      try {
        localStorage.setItem("kosmora.sidebar.collapsed.v1", String(collapsed));
      } catch {
        /* Collapsing does not depend on local storage. */
      }
  }, [collapsed, hydrated]);
  const toggle = useCallback(() => setCollapsed((value) => !value), []);
  return { collapsed, toggle };
}
export function useSidebarWidth() {
  const [preview, setPreview] = useState<number | null>(null);
  const [width, setWidth] = useState(DEFAULT);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(KEY));
      if (Number.isFinite(saved) && saved >= MIN) setWidth(bound(saved));
    } catch {
      /* Local preference is optional. */
    }
    setReady(true);
    const resized = () => {
      if (window.innerWidth > 860) setWidth((current) => bound(current));
    };
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, []);
  useEffect(() => {
    if (ready)
      try {
        localStorage.setItem(KEY, String(width));
      } catch {
        /* Resizing still works for this visit. */
      }
  }, [width, ready]);
  return { width, preview, setPreview, setWidth: (value: number) => setWidth(bound(value)) };
}
export function SidebarResize({
  width,
  onChange,
  collapsed = false,
  onToggle,
  onPreview
}: {
  width: number;
  onChange: (width: number) => void;
  collapsed?: boolean;
  onToggle?: () => void;
  onPreview?: (width: number | null) => void;
}) {
  const start = useRef<{
    id: number;
    x: number;
    initial: number;
    direction: number;
    next: number | null;
  } | null>(null);
  function cancel(el: HTMLDivElement) {
    start.current = null;
    el.removeAttribute("data-resizing");
    onPreview?.(null);
  }
  return (
    <div
      className="sidebar-resizer"
      role="separator"
      aria-label="Ширина боковой панели"
      aria-orientation="vertical"
      aria-valuemin={onToggle ? 0 : MIN}
      aria-valuemax={MAX}
      aria-valuenow={collapsed ? 0 : width}
      aria-valuetext={collapsed ? "Панель свёрнута" : `${width} пикселей`}
      tabIndex={0}
      title={
        collapsed
          ? "Потяните от края, чтобы открыть панель"
          : "Потяните к краю, чтобы свернуть. Двойной щелчок — стандартная ширина."
      }
      onDoubleClick={() => (collapsed ? onToggle?.() : onChange(DEFAULT))}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary || start.current) return;
        start.current = {
          id: e.pointerId,
          x: e.clientX,
          initial: collapsed ? 0 : width,
          direction: direction(),
          next: null
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.setAttribute("data-resizing", "true");
        e.preventDefault();
      }}
      onPointerMove={(e) => {
        const drag = start.current;
        if (!drag || drag.id !== e.pointerId) return;
        const delta = (e.clientX - drag.x) * drag.direction;
        if (drag.next === null && Math.abs(delta) < 3) return;
        const raw = drag.initial + delta;
        drag.next = onToggle && raw < MIN ? Math.max(0, Math.round(raw)) : bound(raw);
        if (onPreview) onPreview(drag.next);
        else onChange(bound(raw));
      }}
      onPointerUp={(e) => {
        const drag = start.current;
        if (!drag || drag.id !== e.pointerId) return;
        const next = drag.next;
        cancel(e.currentTarget);
        if (next === null) return;
        // Preserve the last open width when dragging through the minimum into the edge.
        const hide = !!onToggle && next < (collapsed ? 48 : MIN / 2);
        if (!hide && (!collapsed || next >= MIN)) onChange(bound(next));
        if (hide !== collapsed) onToggle?.();
      }}
      onLostPointerCapture={(e) => {
        if (start.current?.id === e.pointerId) cancel(e.currentTarget);
      }}
      onPointerCancel={(e) => {
        if (start.current?.id === e.pointerId) cancel(e.currentTarget);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && onToggle) {
          e.preventDefault();
          onToggle();
          return;
        }
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const delta = (e.key === "ArrowRight" ? 1 : -1) * direction() * (e.shiftKey ? 32 : 8);
        if (collapsed) {
          if (e.key === "End" || (e.key !== "Home" && delta > 0)) onToggle?.();
          return;
        }
        onChange(e.key === "Home" ? MIN : e.key === "End" ? MAX : width + delta);
      }}
    />
  );
}
function direction() {
  return document.documentElement.dataset.adaptiveSidebar === "right" && window.innerWidth > 860
    ? -1
    : 1;
}
