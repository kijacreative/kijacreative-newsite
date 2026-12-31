import type { Metadata } from "next";
import { BOT_INFO_URL, COMPANY_NAME, PRODUCT_NAME } from "@/engine/brand";
import { METHODOLOGY } from "@/engine/scoring/methodology";
import type { CategoryId } from "@/engine/scoring/types";
import { ScanForm } from "./_components/ScanForm";

// The scan form's action keeps the queue running after its response, so it needs the same time as the scan API routes.
export const maxDuration = 120;

export const metadata: Metadata = {
  title: { absolute: `Is your website working as hard as you are? | ${COMPANY_NAME}` },
  description: "Enter your website address and get a plain-language report on how your site is built, how search engines read it and how clearly it leads a customer to act, with the evidence behind every finding. Free, no account.",
  alternates: { canonical: "/" },
};

const WHAT: Record<CategoryId, string> = {
  seo: "Whether search engines can find, read and show the pages that matter.",
  technical: "Speed, security, structure and accessibility.",
  aeo: "Whether your pages answer real questions in a way answer engines can quote.",
  geo: "Whether AI assistants know who you are and recommend you.",
  design: "Whether the site looks like a business customers can trust, and like you.",
  conversion: "Whether a visitor can easily buy, book or get in touch.",
  authority: "The proof you are real: reviews, policies, contact details and consistent facts.",
};
const ORDER: CategoryId[] = ["seo", "technical", "aeo", "geo", "design", "conversion", "authority"];

export default function Home() {
  return (
    <main id="main">
      <section className="gi-wrap gi-hero" aria-labelledby="hero-h">
        <p className="gi-eyebrow">Website analysis from {COMPANY_NAME}</p>
        <h1 id="hero-h" className="gi-h1 gi-h1--hero">
          Is your website working as hard as you are?
        </h1>
        <p className="gi-lede">
          Enter your address. You get a plain-language report on how your site is built, how search engines read it and how clearly it leads a customer to act, with the evidence behind every finding.
        </p>
        <ScanForm id="home" />
      </section>

      <section className="gi-wrap gi-section" aria-labelledby="get-h">
        <h2 id="get-h" className="gi-h2">
          What you get
        </h2>
        <ul className="gi-cards">
          <li className="gi-card">
            <h3>How you perform</h3>
            <p>A score out of 100 across search, technical health, content, design, conversion and trust. It is shown only when enough could be measured to be fair.</p>
          </li>
          <li className="gi-card">
            <h3>Where it matters</h3>
            <p>Findings ranked by what would change the most for your customers, each tied to the page it came from, so you can check it yourself.</p>
          </li>
          <li className="gi-card">
            <h3>What to do next</h3>
            <p>A short roadmap that fixes what is broken first, and recommends a rebuild only when the evidence calls for one.</p>
          </li>
        </ul>
      </section>

      <section className="gi-wrap gi-section" aria-labelledby="how-h">
        <h2 id="how-h" className="gi-h2">
          How it works
        </h2>
        <ol className="gi-how">
          <li>
            <h3>You give us an address</h3>
            <p>No account, no card, no call.</p>
          </li>
          <li>
            <h3>We read your public pages</h3>
            <p>
              The way a visitor would, politely and slowly, following your robots.txt. We never log in, submit a form or buy anything. <a href={BOT_INFO_URL}>About our crawler</a>.
            </p>
          </li>
          <li>
            <h3>You read your report</h3>
            <p>The link is private to you and stays open for seven days.</p>
          </li>
        </ol>
      </section>

      <section className="gi-wrap gi-section" aria-labelledby="measure-h">
        <h2 id="measure-h" className="gi-h2">
          What we measure
        </h2>
        <p className="gi-lede gi-lede--tight">
          Seven areas, weighted openly. {METHODOLOGY.name} is calculated by published rules, never by an AI. <a href="/methodology">Read the full method</a>.
        </p>
        <ul className="gi-cats">
          {ORDER.map((id) => (
            <li key={id}>
              <span className="gi-cats__weight" aria-label={`${METHODOLOGY.baseWeights[id]} of 100 points`}>
                {METHODOLOGY.baseWeights[id]}
              </span>
              <span>
                <strong>{METHODOLOGY.categoryLabels[id]}</strong>
                <br />
                {WHAT[id]}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="gi-band" aria-labelledby="honest-h">
        <div className="gi-wrap">
          <h2 id="honest-h" className="gi-h2">
            Honest by design
          </h2>
          <ul className="gi-list">
            <li>Anything we could not measure says so. We never fill a gap with a guess.</li>
            <li>Every finding links to the evidence it came from.</li>
            <li>When we could not measure enough, we hold back the overall score instead of inflating it.</li>
            <li>We read only what any visitor can see, and your report is never made public.</li>
          </ul>
        </div>
      </section>

      <footer className="gi-wrap gi-footer">
        <p>
          {PRODUCT_NAME} by {COMPANY_NAME}
        </p>
        <nav aria-label="About this tool">
          <a href="/methodology">Method</a>
          <a href="/bot">Our crawler</a>
          <a href="/privacy">Privacy</a>
        </nav>
      </footer>
    </main>
  );
}
