import type { Metadata } from "next";
import { COMPANY_NAME } from "@/engine/brand";
import { PUBLIC_RETENTION_DAYS } from "@/engine/scan/retention";
import { CACHE_HOURS, SCAN_TTL_DAYS } from "@/engine/scan/service";

export const metadata: Metadata = { title: "Privacy", description: "What the website analyzer keeps, for how long, and why.", alternates: { canonical: "/privacy" } };

export default function PrivacyPage() {
  return (
    <main id="main" className="gi-wrap gi-prose">
      <p className="gi-eyebrow">Privacy</p>
      <h1 className="gi-h1">What we keep</h1>
      <p className="gi-lede">The analyzer needs a website address and nothing else. There is no account and no sign-up.</p>

      <h2>What is stored</h2>
      <ul>
        <li>The website address you enter, and what was found on its public pages.</li>
        <li>A scrambled (salted, one-way) form of your network address, used only to limit how many analyses one visitor can start. We do not store the address itself.</li>
        <li>Your result, reachable only through the private link shown to you. We store only a one-way fingerprint of that link, so we cannot recover it for you.</li>
      </ul>

      <h2>How long</h2>
      <p>
        A result stays open for {SCAN_TTL_DAYS} days. After {PUBLIC_RETENTION_DAYS} days we delete it for good, together with the website address you entered and
        everything we measured. A recent result for the same website is reused for {CACHE_HOURS} hours so that a site is not read again and again.
      </p>

      <h2>What we do not do</h2>
      <ul>
        <li>We do not publish or index your result.</li>
        <li>We do not sell or share what we find.</li>
        <li>We do not contact a business because it was analysed.</li>
        <li>We use no advertising trackers on these pages.</li>
      </ul>

      <h2>Questions or removal</h2>
      <p>To have a result removed early, or to ask what we hold, contact {COMPANY_NAME} through kijacreative.com and include the link to your result.</p>
    </main>
  );
}
