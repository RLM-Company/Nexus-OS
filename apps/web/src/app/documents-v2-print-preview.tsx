"use client";
import { useEffect, useRef, useState } from "react";
import type { DocumentsV2 } from "@cosmora/contracts";
import { buildBrowserDocumentLayout, type BrowserLayout } from "./documents-v2-pagination-renderer";
import styles from "./documents-v2-editor.module.css";

export function DocumentPrintPreview({
  document: doc,
  projectId
}: {
  document: DocumentsV2;
  projectId: string;
}) {
  const host = useRef<HTMLDivElement>(null),
    frame = useRef<HTMLIFrameElement | null>(null);
  const [layout, setLayout] = useState<BrowserLayout | null>(null);
  const [error, setError] = useState("");
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const controller = new AbortController(),
      target = host.current;
    const timer = setTimeout(() => {
      controller.abort();
      setError("Превышено время подготовки предпросмотра.");
    }, 30000);
    void buildBrowserDocumentLayout(doc, projectId, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted && target) {
          target.replaceChildren(...result.pages);
          setLayout(result);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError(
            "Не удалось сформировать предпросмотр. Проверьте поля, размеры ресурсов и объём документа."
          );
      })
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      controller.abort();
      target?.replaceChildren();
      frame.current?.remove();
      frame.current = null;
    };
  }, [doc, projectId]);
  const print = async () => {
    if (!layout?.printable || frame.current || printing) return;
    const iframe = window.document.createElement("iframe");
    iframe.title = "Печать документа";
    Object.assign(iframe.style, {
      position: "fixed",
      left: "-10000px",
      top: "0",
      width: layout.size.width + "mm",
      height: layout.size.height + "mm",
      border: "0"
    });
    frame.current = iframe;
    setPrinting(true);
    setError("");
    window.document.body.append(iframe);
    const cleanup = () => {
      iframe.remove();
      if (frame.current === iframe) {
        frame.current = null;
        setPrinting(false);
      }
    };
    try {
      const paper = iframe.contentDocument,
        win = iframe.contentWindow;
      if (!paper || !win) throw Error("PRINT_UNAVAILABLE");
      const css = paper.createElement("style");
      css.textContent =
        "@page{size:" +
        layout.size.width +
        "mm " +
        layout.size.height +
        "mm;margin:0}html,body{margin:0;padding:0}.kosmora-document-print-page{break-after:page;print-color-adjust:exact;-webkit-print-color-adjust:exact}.kosmora-document-print-page:last-child{break-after:auto}";
      paper.head.append(css);
      paper.body.replaceChildren(...layout.pages.map((page) => paper.importNode(page, true)));
      await Promise.race([
        Promise.all([
          paper.fonts.ready,
          ...Array.from(paper.images).map((image) => image.decode())
        ]),
        new Promise<never>((_, reject) => setTimeout(() => reject(Error("PRINT_TIMEOUT")), 15000))
      ]);
      if (frame.current !== iframe) return;
      win.addEventListener("afterprint", cleanup, { once: true });
      win.focus();
      win.print();
    } catch {
      cleanup();
      setError("Печать недоступна в этом браузере или не загрузились ресурсы.");
    }
  };
  return (
    <section className={styles.printPreview} aria-label="Печатный предпросмотр">
      <div className={styles.toolbar}>
        <strong>
          {layout
            ? layout.pages.length +
              " стр. · " +
              layout.size.width +
              " × " +
              layout.size.height +
              " мм"
            : "Подготовка страниц…"}
        </strong>
        <button
          type="button"
          disabled={!layout?.printable || printing}
          onClick={() => void print()}
        >
          Печать / сохранить PDF
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {layout?.warnings.map((warning) => (
        <p key={warning} role="status">
          {warning}
        </p>
      ))}
      {layout && !layout.printable && <p>Печать заблокирована: исправьте переполнение страниц.</p>}
      <small>
        Предпросмотр измерен браузером. Результат зависит от доступных шрифтов и настроек печати:
        масштаб 100%, системные колонтитулы отключены.
      </small>
      <div className={styles.printPages} ref={host} />
    </section>
  );
}
