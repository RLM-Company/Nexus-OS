"use client";
import { SettingsCenter } from "./settings-center";
export default function PersonalSettings() {
  return (
    <main className="standalone-pref">
      <SettingsCenter standalone initialTab="profile-settings" onPro={() => location.assign("/")} />
    </main>
  );
}
