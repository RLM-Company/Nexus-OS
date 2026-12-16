"use client";
import { useId, useState, useRef, useEffect, type ComponentPropsWithoutRef } from "react";
import { createPortal } from "react-dom";
import { WorkspaceIcon } from "../workspace-icons";

export function OrbitSelect(props: ComponentPropsWithoutRef<"select">) {
  const id = useId(),
    ref = useRef<HTMLSelectElement>(null),
    button = useRef<HTMLButtonElement>(null),
    list = useRef<HTMLDivElement>(null);
  const [label, setLabel] = useState(""),
    [index, focus] = useState(-1),
    [name, setName] = useState("");
  const buffer = useRef({ time: 0, query: "" });
  const options = () => Array.from(ref.current?.options ?? []);
  useEffect(() => {
    const el = ref.current!;
    setLabel(el.selectedOptions[0]?.text ?? "Выберите…");
    setName(props["aria-label"] || el.labels?.[0]?.firstChild?.textContent?.trim() || "Выбор");
  }, [props]);
  const open = index >= 0;
  useEffect(() => {
    if (!open) return;
    const update = () => {
      const anchor = button.current!,
        popup = list.current!;
      const box = anchor.getBoundingClientRect();
      const width = Math.min(innerWidth - 24, Math.max(190, box.width));
      const below = innerHeight - box.bottom - 18,
        above = box.top - 18,
        up = below < Math.min(300, popup.scrollHeight) && above > below;
      Object.assign(popup.style, {
        width: width + "px",
        left: Math.max(12, Math.min(box.left, innerWidth - width - 12)) + "px",
        top: up ? "auto" : box.bottom + 6 + "px",
        bottom: up ? innerHeight - box.top + 6 + "px" : "auto",
        maxHeight: Math.max(48, Math.min(300, up ? above : below)) + "px"
      });
    };
    update();
    const outside = (e: Event) => {
      if (!button.current?.contains(e.target as Node) && !list.current?.contains(e.target as Node))
        focus(-1);
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);
  useEffect(() => {
    if (open) list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index, open]);
  const choose = (i: number) => {
    const el = ref.current!;
    if (el.matches(":disabled") || !el.options[i] || el.options[i]?.disabled) return;
    el.selectedIndex = i;
    setLabel(el.options[i].text);
    el.dispatchEvent(new Event("change", { bubbles: true }));
    focus(-1);
    button.current?.focus({ preventScroll: true });
  };
  const move = (i: number, step: number) => {
    const rows = options();
    for (let k = i; k >= 0 && k < rows.length; k += step)
      if (!rows[k]?.disabled) {
        focus(k);
        break;
      }
  };
  const show = () => {
    const start = ref.current!.selectedIndex;
    move(start >= 0 && !options()[start]?.disabled ? start : 0, 1);
  };
  return (
    <span className="orbit-field">
      <select
        {...props}
        ref={ref}
        tabIndex={-1}
        aria-hidden="true"
        hidden
        onFocus={() => button.current?.focus()}
      />
      <button
        ref={button}
        type="button"
        role="combobox"
        aria-label={name}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? id + index : undefined}
        disabled={props.disabled}
        onBlur={() => focus(-1)}
        onClick={() => (open ? focus(-1) : show())}
        onKeyDown={(e) => {
          if (e.key === "Tab") {
            focus(-1);
            return;
          }
          if (e.key === "Escape" && open) {
            e.stopPropagation();
            e.preventDefault();
            focus(-1);
            return;
          }
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (open) choose(index);
            else show();
            return;
          }
          if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
            e.preventDefault();
            if (e.key === "Home") move(0, 1);
            else if (e.key === "End") move(options().length - 1, -1);
            else if (!open) show();
            else {
              const step = e.key === "ArrowUp" ? -1 : 1;
              move(index + step, step);
            }
            return;
          }
          if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
            const now = Date.now();
            buffer.current = {
              time: now,
              query:
                (now - buffer.current.time < 650 ? buffer.current.query : "") + e.key.toLowerCase()
            };
            const i = options().findIndex(
              (o) => !o.disabled && o.text.toLowerCase().startsWith(buffer.current.query)
            );
            if (i >= 0) focus(i);
          }
        }}
      >
        <span>{label}</span>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M4 6l4 4 4-4"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open &&
        createPortal(
          <div
            ref={list}
            className="orbit-popup"
            role="listbox"
            aria-label={name}
            id={id}
            // The list lives in document.body. Keep a choice inside its owning
            // settings panel for document-level outside-pointer handlers.
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
            }}
          >
            {options().map((o, i) => (
              <div
                role="option"
                id={id + i}
                key={i}
                aria-selected={o.selected}
                aria-disabled={o.disabled}
                data-focus={i === index}
                onClick={() => choose(i)}
              >
                {["orbit", "warm", "dark"].includes(o.value) && <i data-swatch={o.value} />}
                {o.text}
                {o.selected && <WorkspaceIcon name="check" />}
              </div>
            ))}
          </div>,
          document.body
        )}
    </span>
  );
}
