import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { PRODUCT_NAME } from "@/engine/brand";
import "@/styles/kija-tokens.css";
import "./kija.css";
import "./landing.css";

// The same self-hosted League Gothic + Lato files as kijacreative.com, so no
// third-party request sits on the critical path.
const display = localFont({
  src: "./fonts/league-gothic-latin-400-normal.woff2",
  weight: "400",
  variable: "--font-display",
  display: "swap",
});
const body = localFont({
  src: [
    { path: "./fonts/lato-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/lato-latin-400-italic.woff2", weight: "400", style: "italic" },
    { path: "./fonts/lato-latin-700-normal.woff2", weight: "700", style: "normal" },
    { path: "./fonts/lato-latin-900-normal.woff2", weight: "900", style: "normal" },
  ],
  variable: "--font-body",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.PUBLIC_BASE_URL ?? "http://localhost:3000"),
  title: { default: PRODUCT_NAME, template: `%s | ${PRODUCT_NAME}` },
  description:
    "See how your business performs. Discover where your competitors are winning. Understand what is possible. A website and competitive analysis from Kija Creative.",
  applicationName: PRODUCT_NAME,
};

export const viewport: Viewport = {
  themeColor: "#F5F3EC",
  width: "device-width",
  initialScale: 1,
};

export default function KijaRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body className="gi-body">
        <a className="gi-skip" href="#main">Skip to content</a>
        {children}
      </body>
    </html>
  );
}
