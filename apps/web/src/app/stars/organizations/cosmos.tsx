"use client";
import { useEffect, useRef, useState } from "react";
import { Companion } from "../../companion";
import { companions } from "../../pet-appearance";
export const skies = [
  ["violet", "Кассиопея"],
  ["blue", "Ледяной океан"],
  ["night", "Затмение"],
  ["dawn", "Рассвет"],
  ["polar", "Северное сияние"],
  ["dust", "Млечный Путь"]
] as const;
export const moods = [
  ["idle", "Покой"],
  ["happy", "Радость"],
  ["wink", "Подмигивание"],
  ["think", "Раздумье"],
  ["work", "За ноутбуком"],
  ["sleep", "Сон"],
  ["wow", "Удивление"]
] as const;
export type Look = { skin: string; mood: string };
export const looks = [
  "violet",
  "orbi",
  "atlas",
  "quasar",
  "nova",
  "comet",
  "saturn",
  "nebula",
  "pulsar",
  "earth",
  "ruby",
  "mint",
  "eclipse"
];
export function Face({ look }: { look: Look }) {
  return (
    <span
      className="stellar-face"
      data-friend={look.skin.startsWith("data:") ? "violet" : look.skin}
      data-mood={look.mood}
    >
      {look.skin.startsWith("data:image/webp;base64,") ? (
        <img src={look.skin} alt="" draggable={false} />
      ) : (
        <Companion variant={look.skin} />
      )}
      {look.mood === "work" && (
        <svg className="mini-mac" viewBox="0 0 84 53" aria-hidden="true">
          <path
            d="M13 46L7 8Q6 3 12 3H72Q78 3 77 8L71 46Z"
            fill="#9389cc"
            stroke="#ece8ff"
            strokeWidth="2"
          />
          <path d="M2 45H82Q81 51 76 51H8Q3 51 2 45" fill="#f1eaff" />
          <path d="M42 15Q43 24 51 24Q43 25 42 33Q41 25 33 24Q41 23 42 15" fill="white" />
        </svg>
      )}
      {look.mood === "sleep" && <i aria-hidden="true">z ᶻ</i>}
      {look.mood === "think" && <i aria-hidden="true">···</i>}
    </span>
  );
}
export function Wardrobe({ look, onChange }: { look: Look; onChange: (v: Look) => void }) {
  const [error, err] = useState("");
  async function upload(file: File) {
    try {
      if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 5000000)
        throw Error();
      const b = await createImageBitmap(file),
        s = Math.min(b.width, b.height);
      const c = document.createElement("canvas");
      c.width = c.height = 128;
      c.getContext("2d")!.drawImage(b, (b.width - s) / 2, (b.height - s) / 2, s, s, 0, 0, 128, 128);
      b.close();
      const skin = c.toDataURL("image/webp", 0.75);
      if (!skin.startsWith("data:image/webp;base64,") || skin.length > 24576) throw Error();
      onChange({ ...look, skin });
      err("");
    } catch {
      err("Выберите PNG, JPEG или WebP до 5 МБ.");
    }
  }
  return (
    <div className="wardrobe">
      <div className="try-on">
        <Face look={look} />
        <div>
          <b>{companions.find(([v]) => v === look.skin)?.[1] ?? "Свой аватар"}</b>
          <select
            aria-label="Выражение персонажа"
            value={look.mood}
            onChange={(e) => onChange({ ...look, mood: e.target.value })}
          >
            {moods.map(([k, t]) => (
              <option key={k} value={k}>
                {t}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="skin-grid">
        {companions.map(([skin, label]) => (
          <button
            type="button"
            title={label}
            aria-label={label}
            key={skin}
            aria-pressed={skin === look.skin}
            onClick={() => onChange({ ...look, skin })}
          >
            <Face look={{ skin, mood: "idle" }} />
          </button>
        ))}
      </div>
      <label className="avatar-upload">
        Загрузить свой аватар
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
        />
      </label>
      <small>Внешность ИИ-агента сохраняется вместе с настройками команды.</small>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
const scenes = [
  [
    "Привет, я Космора",
    "Здесь, в Stars, я помогу собрать команду ИИ-агентов. Полетели, покажу, как всё устроено."
  ],
  [
    "Познакомьтесь с Орби",
    "Дважды нажмите на свободное место карты. Выберите облик, дайте агенту имя и опишите, за что он отвечает."
  ],
  [
    "Свяжите агентов",
    "Зажмите Shift и протяните линию от меня к Орби. На телефоне удерживайте агента и выберите «Связать с агентом»."
  ],
  [
    "Пора за работу",
    "Нажмите на агента, чтобы поговорить с ним. Двигайте карту за фон, меняйте масштаб колёсиком или двумя пальцами."
  ]
] as const;
export function Welcome({ close, still = false }: { close: () => void; still?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null),
    actor = useRef<HTMLDivElement>(null);
  const [step, go] = useState(0),
    [pause, freeze] = useState(false);
  const [quiet, setQuiet] = useState(still);
  const elapsed = useRef(0),
    location = useRef({ x: -0.16, y: 0.78 });
  const jump = (n: number) => {
    elapsed.current = 0;
    go(n);
  };
  useEffect(() => {
    ref.current?.showModal();
    ref.current?.focus();
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () =>
      setQuiet(still || mq.matches || document.documentElement.dataset.still === "true");
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [still]);
  useEffect(() => {
    const star = actor.current,
      stage = star?.parentElement;
    if (!star || !stage) return;
    const dots = Array.from(stage.querySelectorAll<HTMLElement>(".comet-tail i"));
    const origin = { ...location.current },
      start = elapsed.current;
    let raf = 0,
      last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(80, now - last);
      last = now;
      if (!quiet && !pause && !document.hidden) elapsed.current += dt;
      const t = elapsed.current / 1000,
        w = stage.clientWidth,
        h = stage.clientHeight;
      const span = Math.min(w * 0.88, h * 1.7, 860);
      const aim = [0, -0.238, -0.24, 0.055][step]!;
      const u = quiet ? 1 : Math.min(1, (elapsed.current - start) / (step ? 1350 : 2040));
      const lerp = (1 - Math.cos(u * Math.PI)) / 2;
      const clock = quiet ? 0 : t;
      const tx = w / 2 + span * (aim + Math.sin(clock * 1.46) * 0.047),
        ty = h * (0.54 + 0.061 * Math.sin(clock * 2.4));
      const x = origin.x * w * (1 - lerp) + tx * lerp;
      const y = origin.y * h * (1 - lerp) + ty * lerp - Math.sin(u * Math.PI) * h * 0.28;
      location.current = { x: x / w, y: y / h };
      const tilt = quiet
        ? 0
        : (step === 1 ? -20 : 17) * Math.sin(Math.PI * u) + Math.sin(clock * 1.65) * 6;
      star.style.transform =
        "translate3d(" +
        x +
        "px," +
        y +
        "px,0) translate(-50%,-50%) rotate(" +
        tilt +
        "deg) scale(" +
        (step === 0 ? 1 : 0.77) * (1 - 0.32 * Math.sin(Math.PI * u)) +
        ")";
      dots.forEach((d, i) => {
        const a = (i + 1) / dots.length;
        const k = Math.max(0, u - a * 0.28);
        const r = (1 - Math.cos(k * Math.PI)) / 2;
        const dx = origin.x * w * (1 - r) + tx * r - Math.cos(clock * 1.4) * a * span * 0.135;
        const dy =
          origin.y * h * (1 - r) +
          ty * r -
          Math.sin(k * Math.PI) * h * 0.28 -
          Math.cos(clock * 2.4) * a * h * 0.22 +
          Math.sin(i * 8 + clock) * 9;
        d.style.transform = "translate(" + dx + "px," + dy + "px) scale(" + (1 - a * 0.86) + ")";
        d.style.opacity = quiet ? "0" : String(0.92 - a * 0.69);
      });
      stage.style.setProperty("--scene-time", String(Math.min(1, t / 8)));
      if (t >= 8 && step < 3 && !quiet && !pause) {
        jump(step + 1);
        return;
      }
      if (!pause && !quiet) raf = requestAnimationFrame(tick);
    };
    tick(last);
    const resize = () => {
      if (quiet || pause) tick(performance.now());
    };
    window.addEventListener("resize", resize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, [step, quiet, pause]);
  return (
    <dialog
      className="first-light flight"
      data-stopped={pause || quiet}
      data-quiet={quiet}
      data-scene={step}
      tabIndex={-1}
      ref={ref}
      onCancel={close}
      aria-label="Знакомство со Stars"
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") jump(Math.max(0, step - 1));
        if (e.key === "ArrowRight") jump(Math.min(3, step + 1));
      }}
    >
      <div className="flight-head">
        <strong>
          <svg width="25" height="25" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M10 2Q10 12 1 12Q10 12 10 22Q10 12 19 12Q10 12 10 2M19 1V9M15 5H23"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
            />
          </svg>{" "}
          Stars
        </strong>
        <button className="skip-star" onClick={close}>
          Пропустить
        </button>
      </div>
      <div className="flight-stage" aria-hidden="true">
        <div className="flight-orbits">
          <i />
          <i />
          <i />
        </div>
        {step === 2 && (
          <svg className="demo-beam" viewBox="0 0 600 200" preserveAspectRatio="none">
            <path d="M142 109Q277 8 454 96" pathLength="1" />
            <circle r="6">
              <animateMotion dur="2.6s" path="M142 109Q277 8 454 96" repeatCount="indefinite" />
            </circle>
          </svg>
        )}
        <div className="comet-tail">
          {Array.from({ length: 22 }, (_, i) => (
            <i key={i} />
          ))}
        </div>
        <div ref={actor} className="flight-cloud">
          <Face look={{ skin: "violet", mood: ["wink", "happy", "think", "happy"][step]! }} />
        </div>
        {step > 0 && (
          <div className="flight-guest">
            <Face look={{ skin: "orbi", mood: step === 3 ? "work" : "idle" }} />
            <b>Орби</b>
          </div>
        )}
        {step === 1 && <div className="echo-tap" />}
        {step === 3 && <div className="demo-note">Привет! Что исследуем?</div>}
      </div>
      <div className="flight-script">
        <div key={step} aria-live="polite">
          <h2>{scenes[step]![0]}</h2>
          <p>{scenes[step]![1]}</p>
        </div>
        <div className="flight-controls">
          <div className="scene-dots">
            {scenes.map(([label], i) => (
              <button
                aria-label={label}
                aria-current={i === step}
                key={label}
                onClick={() => jump(i)}
              >
                <i />
              </button>
            ))}
          </div>
          {!quiet && (
            <button
              className="pause-flight"
              aria-label={pause ? "Продолжить" : "Пауза"}
              onClick={() => freeze(!pause)}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 18 18"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d={pause ? "M4 2L16 9L4 16Z" : "M4 3H7V15H4ZM11 3H14V15H11Z"} />
              </svg>
            </button>
          )}
          <button className="next-star" onClick={() => (step === 3 ? close() : jump(step + 1))}>
            {step === 3 ? "Открыть карту" : "Дальше"} <span>→</span>
          </button>
        </div>
      </div>
    </dialog>
  );
}
