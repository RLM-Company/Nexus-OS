import { useEffect, useRef, useState } from "react";
export function ImageBoard({
  url,
  attach
}: {
  url: string;
  attach: ((file: File) => void) | undefined;
}) {
  const [ratio, setRatio] = useState(1),
    [offset, move] = useState(50),
    [error, fail] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const picture = new Image();
    picture.onload = () => {
      const target = canvas.current,
        ctx = target?.getContext("2d");
      if (!target || !ctx) return;
      const w = Math.min(picture.width, picture.height * ratio),
        h = w / ratio,
        scale = Math.min(1, 1600 / Math.max(w, h));
      target.width = Math.max(1, Math.round(w * scale));
      target.height = Math.max(1, Math.round(h * scale));
      ctx.drawImage(
        picture,
        ((picture.width - w) * offset) / 100,
        ((picture.height - h) * offset) / 100,
        w,
        h,
        0,
        0,
        target.width,
        target.height
      );
      fail(false);
    };
    picture.onerror = () => fail(true);
    picture.src = url;
    return () => {
      picture.onload = picture.onerror = null;
    };
  }, [url, offset, ratio]);
  return (
    <div className="image-board">
      <strong>Кадрирование · первый референс</strong>
      <div>
        {[
          ["Квадрат", 1],
          ["16:9", 16 / 9],
          ["9:16", 9 / 16]
        ].map(([label, n]) => (
          <button
            type="button"
            key={label}
            aria-pressed={ratio === n}
            onClick={() => setRatio(Number(n))}
          >
            {label}
          </button>
        ))}
      </div>
      <canvas aria-label="Предпросмотр кадра" ref={canvas} />
      <label>
        Положение{" "}
        <input
          type="range"
          min="0"
          max="100"
          value={offset}
          onChange={(e) => move(Number(e.target.value))}
        />
      </label>
      {error ? (
        <p role="alert">Не удалось подготовить копию.</p>
      ) : (
        <div>
          <button
            type="button"
            onClick={() => {
              if (!canvas.current) return;
              const a = document.createElement("a");
              a.href = canvas.current.toDataURL();
              a.download = "Kosmora.png";
              a.click();
            }}
          >
            Скачать PNG
          </button>
          {attach && (
            <button
              type="button"
              onClick={() =>
                canvas.current?.toBlob((blob) =>
                  blob ? attach(new File([blob], "Кадр.png", { type: "image/png" })) : fail(true)
                )
              }
            >
              Добавить копию
            </button>
          )}
        </div>
      )}
    </div>
  );
}
