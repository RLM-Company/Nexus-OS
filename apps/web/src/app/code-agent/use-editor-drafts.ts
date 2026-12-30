"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readSessionDrafts, writeSessionDrafts, type LocalCodeDraft } from "./session-drafts";

/** Keep typing off the synchronous Storage path, but flush even on immediate reload. */
export function useEditorDrafts() {
  const [drafts] = useState(() => readSessionDrafts());
  const [unavailable, setUnavailable] = useState(false);
  const timer = useRef<number | null>(null);
  const flush = useCallback(() => {
    if (timer.current === null) return;
    window.clearTimeout(timer.current);
    timer.current = null;
    setUnavailable(!writeSessionDrafts(drafts));
  }, [drafts]);
  useEffect(() => {
    const hide = () => {
      if (document.hidden) flush();
    };
    window.addEventListener("beforeunload", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("beforeunload", flush);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hide);
      flush();
    };
  }, [flush]);
  const remember = useCallback(
    (key: string | null, draft: LocalCodeDraft | null) => {
      if (!key) return;
      const previous = drafts.delete(key);
      if (draft) drafts.set(key, draft);
      if (!draft && !previous) return;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, 250);
      if (!draft) flush();
    },
    [drafts, flush]
  );
  return { drafts, remember, unavailable };
}
