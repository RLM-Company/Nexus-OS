"use client";
import { useRef, type CSSProperties } from "react";
import styles from "./effort-slider.module.css";

export function EffortSlider({
  index,
  max,
  label,
  text,
  disabled,
  change,
  commit,
  cancel,
  automatic = false,
  boost = false
}: {
  index: number;
  max: number;
  label: string;
  text: string;
  disabled: boolean;
  change: (n: number) => void;
  commit: (n: number) => void;
  cancel: () => void;
  automatic?: boolean;
  boost?: boolean;
}) {
  const dirty = useRef(false);
  function save(input: HTMLInputElement) {
    if (!dirty.current) return;
    dirty.current = false;
    commit(input.valueAsNumber);
  }
  return (
    <div
      className={styles.range}
      data-power={boost ? (index === max ? "max" : "on") : "off"}
      style={{ "--level": index / max } as CSSProperties}
    >
      <div className={styles.track} aria-hidden="true">
        <div className={styles.fill} />
        <div className={styles.stops}>
          {Array.from({ length: max + 1 }, (_, i) => (
            <i key={i} data-past={i < index} />
          ))}
        </div>
      </div>
      <div className={styles.knob} aria-hidden="true" />
      <input
        aria-label={label}
        aria-valuetext={text}
        type="range"
        min={0}
        max={max}
        step={1}
        value={index}
        disabled={disabled}
        onChange={(e) => {
          dirty.current = true;
          change(e.currentTarget.valueAsNumber);
        }}
        onPointerDown={(e) => {
          if (automatic) dirty.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerUp={(e) => save(e.currentTarget)}
        onBlur={(e) => save(e.currentTarget)}
        onKeyUp={(e) => save(e.currentTarget)}
        onPointerCancel={() => {
          dirty.current = false;
          cancel();
        }}
      />
    </div>
  );
}
