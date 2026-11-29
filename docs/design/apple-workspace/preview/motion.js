// Orbit motion: native scrolling, reversible WAAPI surfaces, no wheel interception.
const OrbitMotion = (() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const running = new Map();
  const ease = "cubic-bezier(.16,1,.3,1)";
  function cancel(el) {
    running.get(el)?.cancel();
    running.delete(el);
  }
  function animate(el, frames, duration = 320, done) {
    cancel(el);
    if (reduced.matches) {
      done?.();
      return;
    }
    const a = el.animate(frames, { duration, easing: ease, fill: "both" });
    running.set(el, a);
    a.finished
      .then(() => {
        if (running.get(el) !== a) return;
        running.delete(el);
        a.cancel();
        done?.();
      })
      .catch(() => {});
  }
  function surface(el, open) {
    const wasHidden = el.hidden;
    const live = wasHidden ? null : getComputedStyle(el);
    const from = live
      ? { opacity: live.opacity, transform: live.transform }
      : { opacity: 0, transform: "translateY(9px) scale(.975)" };
    cancel(el);
    el.dataset.open = String(open);
    el.inert = !open;
    if (wasHidden && !open) return;
    el.hidden = false;
    animate(
      el,
      [
        from,
        open
          ? { opacity: 1, transform: "translateY(0) scale(1)" }
          : { opacity: 0, transform: "translateY(5px) scale(.985)" }
      ],
      open ? 320 : 170,
      () => {
        el.hidden = !open;
      }
    );
  }
  function enter(el) {
    animate(
      el,
      [
        { opacity: 0.15, transform: "translateY(10px)" },
        { opacity: 1, transform: "translateY(0)" }
      ],
      380
    );
  }
  let scrollTarget = null;
  function stopScroll() {
    if (!scrollTarget) return;
    scrollTarget.scrollTo({ top: scrollTarget.scrollTop, behavior: "instant" });
    scrollTarget = null;
  }
  function scrollTo(el, top) {
    scrollTarget = el;
    el.scrollTo({ top, behavior: reduced.matches ? "instant" : "smooth" });
  }
  document.addEventListener("wheel", stopScroll, { passive: true });
  document.addEventListener("touchstart", stopScroll, { passive: true });
  document.addEventListener("pointerdown", stopScroll, { passive: true });
  document.addEventListener("keydown", (e) => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key))
      stopScroll();
  });
  document.addEventListener(
    "scrollend",
    (e) => {
      if (e.target === scrollTarget) scrollTarget = null;
    },
    true
  );
  reduced.addEventListener("change", () => {
    stopScroll();
    // Settle visibility and sidebar layout callbacks when preferences change.
    for (const a of running.values()) a.finish();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopScroll();
  });
  return { surface, enter, animate, scrollTo, reduced };
})();
