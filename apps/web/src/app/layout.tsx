import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { AppearanceSync } from "./aurora";
import "./globals.css";
import "./targeted-chat.css";
import "./ui/interface-system.css";
import "./adaptive-ui/adaptive.css";
import "./personal-settings/center.css";
import "./personal-settings/orbit21.css";
import "./feature-library.css";
import "./project-space.css";
import "./aurora.css";
import "./constellation.css";
import "./orbit3.css";
import "./orbit4.css";
import "./cloud-theme.css";
import "./rail.css";
import "./orbit7.css";
import "./stars/organizations/cosmos.css";
import "./orbit-finish.css";
import { AdaptiveUIProvider } from "./adaptive-ui/provider";

export const metadata: Metadata = {
  title: "Kosmora OS",
  description: "Чаты, проекты и рабочие области Kosmora",
  applicationName: "Kosmora",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Kosmora"
  },
  formatDetection: {
    telephone: false
  }
};

export const viewport: Viewport = {
  colorScheme: "light",
  themeColor: "#ffffff",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content"
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="ru" data-design="orbit" data-scroll-behavior="smooth">
      <body>
        <AppearanceSync />
        <AdaptiveUIProvider>{children}</AdaptiveUIProvider>
      </body>
    </html>
  );
}
