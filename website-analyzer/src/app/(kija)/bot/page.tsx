import type { Metadata } from "next";
import { BOT_PRODUCT_TOKEN, BOT_USER_AGENT, COMPANY_NAME, PRODUCT_NAME } from "@/engine/brand";
import { DEFAULT_LIMITS } from "@/engine/crawl/crawler";
import { DEFAULT_POLICY } from "@/engine/net/types";

export const metadata: Metadata = {
  title: "About our crawler",
  description: `What the ${PRODUCT_NAME} crawler does, how it behaves, and how to block it.`,
  alternates: { canonical: "/bot" },
};

export default function BotPage() {
  return (
    <main id="main" className="gi-wrap gi-prose">
      <p className="gi-eyebrow">For website owners</p>
      <h1 className="gi-h1">About our crawler</h1>
      <p className="gi-lede">
        If you found this page from your server logs, {COMPANY_NAME} ran a website analysis that included your site. This is what the crawler does, and how to stop it.
      </p>

      <h2>How to identify it</h2>
      <p>
        Its user agent is <code>{BOT_USER_AGENT}</code>.
      </p>

      <h2>How it behaves</h2>
      <ul>
        <li>It reads public pages only. It never logs in, never submits a form, never creates an account and never buys anything.</li>
        <li>It reads your robots.txt first and obeys it, including a Crawl-delay.</li>
        <li>
          It is slow and small: at most {DEFAULT_LIMITS.maxPages} pages for a quick scan, with a pause of at least {DEFAULT_LIMITS.delayMs / 1000} seconds between requests to your site, one request at a time.
        </li>
        <li>It stops at {DEFAULT_POLICY.maxBytes / 1_000_000} MB per page and {DEFAULT_POLICY.timeoutMs / 1000} seconds per request.</li>
        <li>If your site shows a bot check or a block page, it stops and reports that it was blocked. It does not try to get around it.</li>
        <li>It refuses to follow a link to a private network address, so it cannot be used to reach anything inside someone else&apos;s network.</li>
      </ul>

      <h2>How to block it</h2>
      <p>Add this to your robots.txt and it will not read any of your pages:</p>
      <p>
        <code>User-agent: {BOT_PRODUCT_TOKEN}</code>
        <br />
        <code>Disallow: /</code>
      </p>
      <p>To slow it down instead, use <code>Crawl-delay: 10</code> in the same group.</p>

      <h2>Why it ran</h2>
      <p>Someone, usually the owner of the site or a business considering working with its owner, asked for an analysis of it. The result is private to the person who asked. It is not published or indexed.</p>
    </main>
  );
}
