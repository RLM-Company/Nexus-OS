"use client";
import Link from "next/link";
import { DesktopWidgets } from "../adaptive-ui/desktop";
import { useAdaptiveUI } from "../adaptive-ui/provider";
export default function Desktop() {
  const { profile } = useAdaptiveUI();
  return (
    <main className="adaptive-desktop">
      <header>
        <div>
          <h1>Рабочий стол</h1>
          <p>{profile.name}</p>
        </div>
        <div className="adaptive-controls">
          <Link href="/">Вернуться в чат</Link>
          <Link href="/personal-settings#adaptive-ui">Оформление</Link>
        </div>
      </header>
      <DesktopWidgets />
    </main>
  );
}
