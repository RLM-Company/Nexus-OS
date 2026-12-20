"use client";
import { useEffect, useState } from "react";
import { Pet } from "./pet";
import { Companion } from "./companion";
import { PricingTable } from "./ui/kosmora-controls";

import { clouds, solar, cosmic, companions, useAppearance, change } from "./pet-appearance";
export { AppearanceSync } from "./pet-appearance";
const plans = [
  {
    id: "base",
    name: "Базовый",
    price: "",
    description: "На каждый день",
    features: ["Белый фон", "Фиолетовый акцент"]
  },
  {
    id: "plus",
    name: "Plus",
    price: "",
    description: "Светлое оформление",
    features: ["Белый фон", "Фиолетовый акцент"]
  },
  {
    id: "pro",
    name: "Pro",
    price: "",
    description: "Полярное сияние",
    features: ["Космический фон", "Живые переливы"]
  }
];
export function DemoPlans({ onPro }: { onPro?: () => void } = {}) {
  const { plan } = useAppearance();
  const [prices, setPrices] = useState<{ code: string; amount: string }[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/v1/pay/plans", { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as {
          currency?: string;
          items?: { plan_code: string; amount_minor: number }[];
        };
        if (data.currency !== "RUB" || !Array.isArray(data.items)) return;
        const format = new Intl.NumberFormat("ru-RU", {
          style: "currency",
          currency: "RUB",
          minimumFractionDigits: 0
        });
        setPrices(
          data.items
            .filter(
              (v) =>
                typeof v?.plan_code === "string" &&
                Number.isSafeInteger(v.amount_minor) &&
                v.amount_minor >= 0
            )
            .map((v) => ({ code: v.plan_code, amount: format.format(v.amount_minor / 100) }))
        );
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  return (
    <section className="k-plans" id="appearance-plans">
      <div className="k-banner">
        <Companion />
        <div>
          <h3>Тарифы</h3>
          <span role="status">Деморежим · {plans.find((p) => p.id === plan)?.name}</span>
        </div>
      </div>
      <p>«Купить» сразу меняет оформление в этом браузере. Без списаний и изменений подписки.</p>
      {prices.length ? (
        <section className="live-prices">
          <h4>Цены из каталога Kosmora</h4>
          {prices.map((p) => (
            <div key={p.code}>
              <span>{p.code}</span>
              <b>{p.amount}</b>
            </div>
          ))}
        </section>
      ) : (
        <p>Актуальные цены пока недоступны.</p>
      )}
      <PricingTable
        plans={plans}
        previewPlan={plan}
        onSelect={(id) => {
          change({ plan: id });
          if (id === "pro") {
            if (onPro) {
              document.documentElement.dataset.arrival = "true";
              onPro();
              window.setTimeout(() => delete document.documentElement.dataset.arrival, 3200);
            } else window.location.assign("/?mode=kosmora#aurora");
          }
        }}
      />
      <PetSettings compact />
    </section>
  );
}

export function PetSettings({ compact = false }: { compact?: boolean }) {
  const { friend, still } = useAppearance();
  const collections = [
    { label: "Облачка", pets: clouds },
    { label: "Космос", pets: cosmic },
    { label: "Солнечная система", pets: solar }
  ];
  const family = collections.findIndex(({ pets }) => pets.some(([id]) => id === friend));
  const [group, setGroup] = useState<number | null>(null);
  const active = group ?? family;
  const [mood, setMood] = useState("idle");
  const selected = companions.find(([id]) => id === friend);

  return (
    <div className="pet-settings">
      {!compact && (
        <>
          <h3>Питомец</h3>
          <div className="pet-stage" data-mood={family > 0 ? mood : "idle"}>
            {family > 0 && (
              <select
                aria-label="Реакция в предпросмотре"
                value={mood}
                onChange={(e) => setMood(e.target.value)}
              >
                {[
                  ["idle", "Покой"],
                  ["hi", "Приветствие"],
                  ["think", "Думает"],
                  ["joy", "Радость"],
                  ["wow", "Удивление"],
                  ["sleep", "Сон"]
                ].map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            )}
            <Pet />
          </div>
          <p aria-live="polite">
            <strong>{selected?.[1]}</strong> · Нажмите, потяните или удерживайте
          </p>
        </>
      )}
      <div className="k-options">
        <h4>Питомец и цвет интерфейса</h4>
        <div className="pet-family" role="group" aria-label="Коллекция питомцев">
          {collections.map(({ label }, i) => (
            <button
              type="button"
              key={label}
              aria-pressed={i === active}
              onClick={() => setGroup(i)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="cloud-choices">
          {(collections[active]?.pets ?? clouds).map(([id, name, tone]) => (
            <button
              type="button"
              key={id}
              aria-pressed={friend === id}
              data-friend={id}
              onClick={() => {
                setGroup(null);
                change({ friend: id });
              }}
            >
              <Companion variant={id} />
              <span>
                {name}
                <small>{tone}</small>
              </span>
              <svg
                width="16"
                height="16"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m4 10 4 4 8-9" />
              </svg>
            </button>
          ))}
        </div>
        <label>
          <input
            type="checkbox"
            checked={still}
            onChange={(e) => change({ still: e.target.checked })}
          />{" "}
          Уменьшить движение
        </label>
      </div>
    </div>
  );
}

export function GlowSwitch() {
  const { glow } = useAppearance();
  return (
    <button
      type="button"
      className="glow-switch"
      role="switch"
      aria-checked={glow}
      onClick={() => change({ glow: !glow })}
    >
      <span>Сияние фона Pro</span>
      <i aria-hidden="true" />
    </button>
  );
}
