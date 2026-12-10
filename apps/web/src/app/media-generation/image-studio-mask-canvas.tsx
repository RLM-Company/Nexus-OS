"use client";
import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import styles from "./media-workbench.module.css";

type Point = { x: number; y: number };
type Stroke = { radius: number; points: Point[] };
export function ImageStudioMaskCanvas({
  src,
  disabled,
  onMask
}: {
  src: string;
  disabled: boolean;
  onMask: (file: File) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const current = useRef<Stroke | null>(null);
  const alive = useRef(true);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [brush, setBrush] = useState(28);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const render = () => {
    const element = canvas.current;
    const ctx = element?.getContext("2d");
    if (!element || !ctx) return;
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, element.width, element.height);
    ctx.globalCompositeOperation = "destination-out";
    ctx.strokeStyle = "#000";
    ctx.fillStyle = "#000";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const stroke of [...strokes.current, ...(current.current ? [current.current] : [])]) {
      const first = stroke.points[0];
      if (!first) continue;
      ctx.lineWidth = stroke.radius * 2;
      ctx.beginPath();
      ctx.arc(first.x, first.y, stroke.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      for (const p of stroke.points.slice(1)) ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
  };
  const point = (event: PointerEvent<HTMLCanvasElement>): Point => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(
        0,
        Math.min(
          event.currentTarget.width,
          ((event.clientX - bounds.left) * event.currentTarget.width) / bounds.width
        )
      ),
      y: Math.max(
        0,
        Math.min(
          event.currentTarget.height,
          ((event.clientY - bounds.top) * event.currentTarget.height) / bounds.height
        )
      )
    };
  };
  const finish = () => {
    if (current.current) {
      strokes.current.push(current.current);
      current.current = null;
      setRevision((v) => v + 1);
      render();
    }
  };
  const save = () => {
    if (!canvas.current || !ready || !strokes.current.length || current.current || disabled) return;
    canvas.current.toBlob((blob) => {
      if (!alive.current) return;
      if (!blob || blob.size > 1_500_000) {
        setError("Маска превышает лимит 1,5 МБ.");
        return;
      }
      onMask(new File([blob], "drawn-mask.png", { type: "image/png" }));
      setOpen(false);
    }, "image/png");
  };
  return (
    <section className={styles.references}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setOpen((v) => !v);
          setReady(false);
          strokes.current = [];
          current.current = null;
          setRevision((v) => v + 1);
        }}
      >
        {" "}
        {open ? "Закрыть кисть" : "Нарисовать маску"}{" "}
      </button>
      {open && (
        <>
          <p>
            Закрасьте области, которые ИИ может менять. Остальная часть остаётся защищённой в
            переданной маске; точность зависит от модели.
          </p>
          <div className={styles.maskCanvas}>
            <img
              src={src}
              alt="Исходник для рисования маски"
              onLoad={(event) => {
                const image = event.currentTarget;
                const layer = canvas.current;
                if (
                  !layer ||
                  !image.naturalWidth ||
                  image.naturalWidth * image.naturalHeight > 8_000_000 ||
                  Math.max(image.naturalWidth, image.naturalHeight) > 4096
                ) {
                  setError("Размер исходника не поддерживается.");
                  return;
                }
                layer.width = image.naturalWidth;
                layer.height = image.naturalHeight;
                strokes.current = [];
                current.current = null;
                render();
                setReady(true);
              }}
              onError={() => setError("Исходник недоступен.")}
            />
            <canvas
              ref={canvas}
              aria-label="Маска выделения мышью или касанием"
              onPointerDown={(event) => {
                if (
                  !ready ||
                  disabled ||
                  event.button !== 0 ||
                  current.current ||
                  strokes.current.length >= 80
                )
                  return;
                event.currentTarget.setPointerCapture(event.pointerId);
                const scale =
                  event.currentTarget.width / event.currentTarget.getBoundingClientRect().width;
                current.current = { radius: (brush * scale) / 2, points: [point(event)] };
                render();
              }}
              onPointerMove={(event) => {
                if (!current.current || !event.currentTarget.hasPointerCapture(event.pointerId))
                  return;
                if (current.current.points.length >= 500) return;
                current.current.points.push(point(event));
                render();
              }}
              onPointerUp={finish}
              onPointerCancel={finish}
              onLostPointerCapture={finish}
            />
          </div>
          <label>
            Размер кисти{" "}
            <input
              type="range"
              min={6}
              max={100}
              value={brush}
              onChange={(event) => setBrush(Number(event.target.value))}
            />
            {brush}px
          </label>
          <div data-mask-revision={revision}>
            <button
              type="button"
              disabled={!ready || !strokes.current.length}
              onClick={() => {
                strokes.current.pop();
                render();
                setRevision((v) => v + 1);
              }}
            >
              Отменить штрих
            </button>
            <button
              type="button"
              disabled={!ready}
              onClick={() => {
                strokes.current = [];
                current.current = null;
                render();
                setRevision((v) => v + 1);
              }}
            >
              Очистить
            </button>
            <button
              type="button"
              disabled={!ready || !strokes.current.length || disabled}
              onClick={save}
            >
              Использовать маску
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
          <p>Можно также загрузить готовую PNG-маску без использования кисти.</p>
        </>
      )}
    </section>
  );
}
