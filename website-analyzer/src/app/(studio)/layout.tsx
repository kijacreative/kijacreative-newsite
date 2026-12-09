import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "@/styles/kija-tokens.css";
import "./studio.css";

// The same self-hosted files as the public product, so the studio looks like part of Kija.
const display = localFont({ src: "../(kija)/fonts/league-gothic-latin-400-normal.woff2", weight: "400", variable: "--font-display", display: "swap" });
const body = localFont({
  src: [
    { path: "../(kija)/fonts/lato-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "../(kija)/fonts/lato-latin-400-italic.woff2", weight: "400", style: "italic" },
    { path: "../(kija)/fonts/lato-latin-700-normal.woff2", weight: "700", style: "normal" },
    { path: "../(kija)/fonts/lato-latin-900-normal.woff2", weight: "900", style: "normal" },
  ],
  variable: "--font-body",
  display: "swap",
});

// Private: never indexed, never cached (next.config.ts also sends the headers).
export const metadata: Metadata = {
  title: { default: "Studio", template: "%s | Studio" },
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};
export const viewport: Viewport = { themeColor: "#1E0A1E", width: "device-width", initialScale: 1 };

export default function StudioRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body className="st-body">
        <a className="st-skip" href="#main">Skip to content</a>
        {children}
      </body>
    </html>
  );
}
