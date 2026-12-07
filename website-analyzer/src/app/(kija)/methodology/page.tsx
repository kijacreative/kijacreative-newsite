import type { Metadata } from "next";
import { INDUSTRY_PROFILES } from "@/engine/industry/profiles";
import { ALL_RULES } from "@/engine/rules";
import { METHODOLOGY } from "@/engine/scoring/methodology";
import type { CategoryId } from "@/engine/scoring/types";

export const metadata: Metadata = {
  title: "How the score works",
  description: "The published method behind the KIJA Digital Growth Score: weights, bands, every check, how missing data is handled, and how competitors are compared.",
  alternates: { canonical: "/methodology" },
};

const ORDER: CategoryId[] = ["seo", "technical", "aeo", "geo", "design", "conversion", "authority"];

export default function MethodologyPage() {
  const byCategory = (id: CategoryId) => ALL_RULES.filter((r) => r.category === id);
  const profiles = Object.values(INDUSTRY_PROFILES);
  return (
    <main id="main" className="gi-wrap gi-prose">
      <p className="gi-eyebrow">Method, version {METHODOLOGY.version}</p>
      <h1 className="gi-h1">How the score works</h1>
      <p className="gi-lede">
        The {METHODOLOGY.name} is calculated from {ALL_RULES.length} published checks by fixed rules. The same evidence always gives the same score. An AI never sets a score. Where AI is used to explain or summarise, it says so.
      </p>

      <h2>The seven areas</h2>
      <table>
        <thead>
          <tr>
            <th scope="col">Area</th>
            <th scope="col">Points</th>
            <th scope="col">Checks</th>
          </tr>
        </thead>
        <tbody>
          {ORDER.map((id) => (
            <tr key={id}>
              <th scope="row">{METHODOLOGY.categoryLabels[id]}</th>
              <td>{METHODOLOGY.baseWeights[id]}</td>
              <td>{byCategory(id).length}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>These are the default weights. Some industries weight the areas differently, and each profile says why (below).</p>

      <h2>Bands</h2>
      <p>The bands are our own descriptive labels. They are not Google ratings and say nothing about rankings.</p>
      <table>
        <thead>
          <tr>
            <th scope="col">Score</th>
            <th scope="col">Band</th>
          </tr>
        </thead>
        <tbody>
          {METHODOLOGY.bands.map((b, i) => (
            <tr key={b.id}>
              <td>{i === 0 ? `${b.min} to 100` : `${b.min} to ${METHODOLOGY.bands[i - 1]!.min - 1}`}</td>
              <th scope="row">{b.label}</th>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>When something cannot be measured</h2>
      <ul>
        <li>A check that could not be measured is shown as not measured. It is never scored as zero and never estimated.</li>
        <li>A check that does not apply to a business is left out and listed as not applicable.</li>
        <li>
          Every score shows how much of it was measured (coverage) and how sure we are (confidence). An area is scored only when at least {Math.round(METHODOLOGY.minCategoryCoverage * 100)}% of its weight was measured. The overall score is withheld unless at least {Math.round(METHODOLOGY.minOverallCoverage * 100)}% was measured.
        </li>
        <li>A page that did not load completely when it was measured is not scored from, so a blocked script cannot make a site look slower than it is.</li>
      </ul>

      <h2>No double counting</h2>
      <p>Every check names the signal it reads, and one signal belongs to one area only. Search, answer readiness and AI discovery are scored separately, and results about readiness, visibility and commercial effect are reported as separate groups.</p>

      <h2>How competitors are compared</h2>
      <p>
        Competitors are chosen for how alike they are to the business: what they sell, who to, where, and how. Each is labelled direct, search or aspirational, and an aspirational reference needs a written reason. Only checks measured on every site, under matching conditions, are compared, so no site is penalised for a gap in the data.
      </p>

      <h2>Industry profiles</h2>
      <p>The areas are weighted for the kind of business. Each profile explains its reasoning.</p>
      {profiles.map((p) => (
        <details key={p.id} className="gi-rules">
          <summary>{p.label}</summary>
          <p>{p.rationale}</p>
          <table>
            <tbody>
              {ORDER.map((id) => (
                <tr key={id}>
                  <th scope="row">{METHODOLOGY.categoryLabels[id]}</th>
                  <td>{p.categoryWeights[id]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ))}

      <h2>Every check</h2>
      <p>Each check lists what it measures, where the standard comes from, and the evidence it needs.</p>
      {ORDER.map((id) => (
        <details key={id} className="gi-rules">
          <summary>
            {METHODOLOGY.categoryLabels[id]} ({byCategory(id).length} checks)
          </summary>
          {byCategory(id).map((r) => (
            <div key={r.id} className="gi-rule">
              <h4>{r.title}</h4>
              <p>{r.methodology}</p>
              <dl>
                <dt>Identifier</dt>
                <dd>
                  <code>{r.id}</code>
                </dd>
                <dt>Weight</dt>
                <dd>{r.weight}</dd>
                <dt>Impact</dt>
                <dd>{r.impact}</dd>
                <dt>Source</dt>
                <dd>{r.source}</dd>
                <dt>Needs</dt>
                <dd>{r.needs.join(", ") || "Nothing beyond the pages"}</dd>
              </dl>
            </div>
          ))}
        </details>
      ))}

      <h2>Changes</h2>
      <p>Any change to weights, thresholds or what a check means raises the version number. A report keeps the version it was made with, so an old score is never silently recalculated.</p>
    </main>
  );
}
