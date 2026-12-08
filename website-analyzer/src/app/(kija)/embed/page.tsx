import type { Metadata } from "next";
import { EmbedForm } from "./EmbedForm";

// The embed is a form and nothing else. Which sites may frame it is decided per request by src/proxy.ts from
// EMBED_ALLOWED_ORIGINS; everything else on this origin refuses to be framed.
//
// Rendered per request on purpose: the frame policy rides on the response, so a cached copy would keep an old
// allow-list for as long as a cache held it.
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Analyze your website", robots: { index: false, follow: false } };

export default function EmbedPage() {
  return (
    <main id="main">
      <EmbedForm />
      <noscript>
        <p className="gi-fine">
          {/* A plain anchor on purpose: it must leave the frame (target _top), which client-side Link navigation cannot do. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/" target="_top">
            Open the analyzer
          </a>
        </p>
      </noscript>
    </main>
  );
}
