"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";

const easing = "cubic-bezier(.16,1,.3,1)";
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Native details semantics with reversible motion, no blocked input or retained clones. */
export function useOrbitDetails(ref: RefObject<HTMLDetailsElement | null>) {
  const animation = useRef<Animation | null>(null);
  const target = useRef(false);
  const change = useCallback(
    (open: boolean) => {
      const details = ref.current;
      const panel = details?.querySelector<HTMLElement>(":scope > :not(summary)");
      if (!details || !panel) return;
      target.current = open;
      const wasClosed = !details.open;
      const live = getComputedStyle(panel);
      const from = wasClosed
        ? { opacity: 0, transform: "translateY(8px) scale(.975)" }
        : { opacity: live.opacity, transform: live.transform };
      animation.current?.cancel();
      panel.inert = !open;
      details.dataset.orbitExpanded = String(open);
      if (reduced() || (wasClosed && !open)) {
        details.open = open;
        animation.current = null;
        return;
      }
      details.open = true;
      const next = panel.animate(
        [
          from,
          open
            ? { opacity: 1, transform: "translateY(0) scale(1)" }
            : { opacity: 0, transform: "translateY(5px) scale(.985)" }
        ],
        {
          duration: open ? 320 : 170,
          easing,
          fill: "both"
        }
      );
      animation.current = next;
      void next.finished
        .then(() => {
          if (animation.current !== next) return;
          details.open = open;
          next.cancel();
          animation.current = null;
        })
        .catch(() => {});
    },
    [ref]
  );
  useEffect(() => {
    const details = ref.current;
    if (!details) return;
    const summary = details.querySelector("summary");
    const click = (event: MouseEvent) => {
      if (!(event.target instanceof Node) || !summary?.contains(event.target)) return;
      // Respect component-level disabled/busy guards on the summary.
      if (event.defaultPrevented || summary.getAttribute("aria-disabled") === "true") return;
      event.preventDefault();
      change(!target.current);
    };
    const outside = (event: PointerEvent) => {
      if (target.current && event.target instanceof Node && !details.contains(event.target))
        change(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !target.current) return;
      event.preventDefault();
      change(false);
      summary?.focus();
    };
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const settle = () => {
      if (media.matches) animation.current?.finish();
    };
    details.addEventListener("click", click);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    media.addEventListener("change", settle);
    return () => {
      animation.current?.cancel();
      details.removeEventListener("click", click);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      media.removeEventListener("change", settle);
    };
  }, [ref, change]);
  return useCallback(() => change(false), [change]);
}

/** Animate a navigation change once, never each streamed token. */
export function useOrbitArrival(ref: RefObject<HTMLElement | null>, identity: string) {
  useEffect(() => {
    if (reduced()) return;
    const root = ref.current;
    const content = root?.querySelector<HTMLElement>(".capability-workspace, .hero, .chat-panel");
    if (!content) return;
    const motion = content.animate(
      [
        { opacity: 0.3, transform: "translateY(8px)" },
        { opacity: 1, transform: "translateY(0)" }
      ],
      { duration: 360, easing }
    );
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const settle = () => {
      if (media.matches) motion.finish();
    };
    media.addEventListener("change", settle);
    return () => {
      motion.cancel();
      media.removeEventListener("change", settle);
    };
  }, [ref, identity]);
}
