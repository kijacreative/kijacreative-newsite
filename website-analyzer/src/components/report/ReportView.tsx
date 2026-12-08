import { PRODUCT_NAME } from "@/engine/brand";
import type { Notice, PeerClass, RecommendationView, ReportDocument, RoadmapBucketId } from "@/engine/reports/types";
import { CategoryStrips, Heatmap, Meter, PriorityBars, RankedScoreBars } from "./charts";
import { plural } from "@/engine/scoring/helpers";
import { dateText, endSentence, MODE_LABELS, NOT_MEASURED, pct, safeHref, SEVERITY_LABELS, SEVERITY_ORDER, scoreText } from "./format";

/**
 * The client-facing report. It renders a frozen ReportDocument and nothing else: no database, no
 * recomputed scores. Everything is server-rendered markup with no script, so it reads the same in
 * the app, in a standalone export and in print. A figure that was not measured says so.
 */

export type GalleryItem = { key: string; siteLabel: string; role: "subject" | "peer"; device: "mobile" | "desktop"; src: string; caption: string; width: number; height: number };

export type ReportViewProps = {
  doc: ReportDocument;
  /** Home page screenshots, supplied by the host so the document stays free of image bytes. */
  gallery?: GalleryItem[];
  /** Open every table twin and ledger (for print and PDF). */
  expandAll?: boolean;
  /** Said under the gallery, for example which sites could not be captured. */
  galleryNote?: string;
};

/** "Search competitor" claims shared searches were observed, so it is used only where search results were sampled. */
const classLabel = (c: PeerClass, searchMeasured: boolean | undefined): string => (c === "direct" ? "Direct peer" : c === "search" ? (searchMeasured ? "Search competitor" : "Partly similar business") : "Aspirational reference");
const EFFORT_LABELS = { small: "Small effort", medium: "Medium effort", large: "Large effort" } as const;
/** Recommendations shown in full per roadmap group. The rest are one click away, so the page stays readable. */
const FULL_CARDS = 3;
const BUCKET_ORDER: RoadmapBucketId[] = ["immediate", "website_brand", "search", "conversion", "long_term"];

function SeverityTag({ severity }: { severity: keyof typeof SEVERITY_LABELS }) {
  return (
    <span className={`rp-sev rp-sev--${severity}`}>
      <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true" focusable="false">
        {severity === "critical" ? <path d="M3 0h4l3 3v4l-3 3H3L0 7V3z" /> : severity === "high" ? <path d="M5 0l5 5-5 5-5-5z" /> : severity === "medium" ? <path d="M5 0l5 9H0z" /> : severity === "low" ? <circle cx="5" cy="5" r="4" fill="none" strokeWidth="2" /> : <circle cx="5" cy="5" r="3" />}
      </svg>
      {SEVERITY_LABELS[severity]}
    </span>
  );
}

function NoticeList({ notices }: { notices: Notice[] }) {
  if (!notices.length) return null;
  return (
    <ul className="rp-notes">
      {notices.map((n, i) => (
        <li key={i} className={`rp-note rp-note--${n.level}`}>
          {n.text}
        </li>
      ))}
    </ul>
  );
}

function Recommendation({ r }: { r: RecommendationView }) {
  return (
    <article className="rp-rec">
      <header>
        <h4>{r.title}</h4>
        <p className="rp-tags">
          <span>{EFFORT_LABELS[r.effort]}</span>
          <span>{r.targetedFix ? "Targeted fix" : "Larger piece of work"}</span>
          <span title="How reliable this one reading is, from where the data came from and how many test runs it rests on. It says nothing about how big the issue is.">Reading reliability {pct(r.confidence)}</span>
        </p>
      </header>
      <dl className="rp-rec__body">
        <div>
          <dt>What we found</dt>
          <dd>{r.whatIsWrong}</dd>
        </div>
        {r.evidence.length ? (
          <div>
            <dt>Evidence</dt>
            <dd>
              <ul>
                {r.evidence.map((e) => (
                  <li key={e.evidenceId}>{e.excerpt}</li>
                ))}
              </ul>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Why it matters</dt>
          <dd>{r.whyItMatters}</dd>
        </div>
        {r.competitorComparison ? (
          <div>
            <dt>Compared with peers</dt>
            <dd>{r.competitorComparison}</dd>
          </div>
        ) : null}
        <div>
          <dt>What we would do</dt>
          <dd>{r.solution}</dd>
        </div>
        <div>
          <dt>What you could expect</dt>
          <dd>{r.expectedBenefit}</dd>
        </div>
        <div>
          <dt>How we would know it worked</dt>
          <dd>{r.successMeasure}</dd>
        </div>
      </dl>
      {r.servicePackage ? (
        <p className="rp-rec__service">
          <strong>{r.servicePackage.name}.</strong> {r.servicePackage.description}
        </p>
      ) : null}
    </article>
  );
}

export function ReportView({ doc, gallery, expandAll, galleryNote }: ReportViewProps) {
  const catLabels = Object.fromEntries(doc.score.categories.map((c) => [c.id, c.label])) as Record<string, string>;
  const cmp = doc.comparison;
  const hasPeers = !!cmp && cmp.bars.length > 1;
  const caution = doc.notices.filter((n) => n.level === "caution");
  // The position section already prints the fairness note, so the list under the peers does not repeat it.
  const comparisonNotes = doc.notices.filter((n) => n.area === "comparison" && n.level !== "caution" && !(hasPeers && n.text === cmp?.fairnessNote));
  const roadmapNotes = doc.notices.filter((n) => n.area === "roadmap" && n.level !== "caution");
  const readinessNotes = doc.notices.filter((n) => n.area === "readiness" && n.level !== "caution");
  const otherNotes = doc.notices.filter((n) => n.level !== "caution" && n.area !== "comparison" && n.area !== "roadmap" && n.area !== "readiness");
  const falls = doc.findings
    .filter((f) => f.status === "scored" && f.score !== null && f.score < 0.85)
    .sort((a, b) => SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity] || (a.score ?? 1) - (b.score ?? 1))
    .slice(0, 8);
  const overallComparable = cmp?.overallPublishable !== false;
  const strongest = overallComparable ? cmp?.bars.find((b) => b.key === cmp.strongestPeerKey) : undefined;
  const nav: Array<[string, string, boolean]> = [
    ["summary", "Summary", true],
    ["position", "Where you stand", hasPeers],
    ["peers", "Who we compared", doc.competitors.length > 0],
    ["checks", "Check by check", hasPeers],
    ["focus", "Where to focus", !!doc.opportunityMap?.length],
    ["performance", "Speed", !!doc.performance],
    ["screens", "Side by side", !!gallery?.length],
    ["roadmap", "Roadmap", !!doc.roadmap?.length],
    ["method", "Method and limits", true],
  ];

  return (
    <div className="rp">
      {!doc.isLive ? (
        <p className="rp-banner" role="status">
          <strong>Demonstration data.</strong> Some figures in this report are fixtures, not measurements of a real site.
        </p>
      ) : null}

      <header className="rp-head">
        <p className="rp-eyebrow">
          {PRODUCT_NAME} <span aria-hidden="true">/</span> {doc.scope.levelLabel}
        </p>
        <h1>{doc.subject.name}</h1>
        <p className="rp-head__meta">
          {doc.subject.domain}
          <span aria-hidden="true"> · </span>
          Analysed {dateText(doc.scope.analysedAt)}
          <span aria-hidden="true"> · </span>
          {doc.scope.pagesAnalysed} pages read
          {hasPeers ? (
            <>
              <span aria-hidden="true"> · </span>
              {doc.scope.competitorsCompared} peers compared
            </>
          ) : null}
        </p>
        {doc.scope.cachedFrom ? (
          <p className="rp-note rp-note--info">
            This report uses a result from {dateText(doc.scope.cachedFrom.analysedAt)} ({doc.scope.cachedFrom.ageDays} days old).
          </p>
        ) : null}
        <nav className="rp-nav" aria-label="Report sections">
          <ul>
            {nav
              .filter(([, , show]) => show)
              .map(([id, label]) => (
                <li key={id}>
                  <a href={`#${id}`}>{label}</a>
                </li>
              ))}
          </ul>
        </nav>
      </header>

      <main id="main" className="rp-main">
        <section id="summary" aria-labelledby="summary-h" className="rp-section">
          <h2 id="summary-h">{doc.headline.title}</h2>
          <p className="rp-lede">{doc.headline.summary}</p>
          <NoticeList notices={caution} />

          <div className="rp-glance">
            <div className="rp-hero" aria-label="Overall KIJA Digital Growth Score">
              {doc.score.overall !== null ? (
                <>
                  <span className="rp-hero__num">{Math.round(doc.score.overall)}</span>
                  <span className="rp-hero__of">out of 100</span>
                  <span className="rp-hero__band">{doc.score.band?.label}</span>
                  {doc.score.confidenceLabel ? <span className="rp-hero__sub">Confidence {doc.score.confidenceLabel}, {pct(doc.score.coverage)} of the score measured</span> : null}
                </>
              ) : (
                <>
                  <span className="rp-hero__withheld">Overall score withheld</span>
                  <span className="rp-hero__sub">{doc.score.suppressedReason ?? "Too little could be measured to give a fair overall score."}</span>
                </>
              )}
            </div>
            <ul className="rp-readings">
              {doc.score.readings.map((r) => (
                <li key={r.id} className="rp-tile">
                  <h3>{r.label}</h3>
                  <p className="rp-tile__value">{r.score === null ? <span className="rp-tile__none">{NOT_MEASURED}</span> : Math.round(r.score)}</p>
                  <Meter value={r.score} label={r.label} />
                  <p className="rp-tile__text">{r.description}</p>
                  <p className="rp-tile__cov">{pct(r.coverage)} of this group measured</p>
                </li>
              ))}
            </ul>
          </div>

          <div className="rp-two">
            <div>
              <h3>What is working</h3>
              {doc.headline.strengths.length ? (
                <ul className="rp-list">
                  {doc.headline.strengths.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              ) : (
                <p>Nothing measured stands out as a strength yet.</p>
              )}
            </div>
            <div>
              <h3>Biggest opportunities</h3>
              {doc.headline.opportunities.length ? (
                <ul className="rp-list">
                  {doc.headline.opportunities.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              ) : (
                <p>No clear opportunities were found in what could be measured.</p>
              )}
            </div>
          </div>

          <h3 className="rp-h3">Score breakdown</h3>
          <ul className="rp-cats">
            {doc.score.categories.map((c) => (
              <li key={c.id}>
                <div className="rp-cats__head">
                  <span className="rp-cats__name">{c.label}</span>
                  <span className="rp-cats__weight">{c.weight}% of the score{c.applicableChecks > 0 ? ` · ${c.measuredChecks} of ${c.applicableChecks} checks measured` : ""}</span>
                  <span className={c.score === null ? "rp-cats__score rp-cats__score--none" : "rp-cats__score"}>{c.score === null ? NOT_MEASURED : Math.round(c.score)}</span>
                </div>
                <Meter value={c.score} label={c.label} />
                <p className="rp-cats__reading">{c.suppressedReason ?? c.reading}</p>
              </li>
            ))}
          </ul>
          {readinessNotes.map((n, i) => (
            <p key={i} className="rp-fair">
              {n.text}
            </p>
          ))}
        </section>

        {hasPeers && cmp ? (
          <section id="position" aria-labelledby="position-h" className="rp-section">
            <h2 id="position-h">Where you stand against your peers</h2>
            <p className="rp-lede">
              {strongest ? <>The highest-scoring business on the shared checks is {strongest.label}. </> : null}
              Scores here use only the checks that could be measured on every site, so nobody is marked down for something we could not see.
              {cmp.twinChecks.length
                ? ` That is ${plural(cmp.sharedRules, "check")} scored, covering ${plural(cmp.sharedChecks, "distinct thing")}, because ${cmp.twinChecks.length === 1 ? "one thing is" : `${cmp.twinChecks.length} things are`} judged under two categories.`
                : ` That is ${plural(cmp.sharedChecks, "check")}.`}
            </p>
            {!overallComparable ? (
              <p className="rp-note rp-note--limitation">The shared checks cover {pct(cmp.sharedCoverage ?? 0)} of the weighted checks, which is not enough for an overall comparison score. The checks that could be compared are listed below, and categories with enough shared checks are scored.</p>
            ) : (
              <RankedScoreBars bars={cmp.bars} strongestKey={cmp.strongestPeerKey} caption="Score on shared checks, 0 to 100" {...(expandAll ? { expandAll } : {})} />
            )}
            <CategoryStrips comparison={cmp} categories={doc.score.categories} caption="Score by category, 0 to 100" {...(expandAll ? { expandAll } : {})} />
            {cmp.categoryComparison.some((c) => !c.compared && c.subjectScored) ? (
              <p className="rp-note rp-note--limitation">
                Not compared, because too few checks could be measured on every site:{" "}
                {cmp.categoryComparison
                  .filter((c) => !c.compared && c.subjectScored)
                  .map((c) => {
                    const label = doc.score.categories.find((x) => x.id === c.id)?.label ?? c.id;
                    return `${label} (${c.sharedChecks} of ${c.applicableChecks} checks shared${c.limitedBy ? `; ${c.limitedBy}` : ""})`;
                  })
                  .join("; ")}
                .
              </p>
            ) : null}
            <p className="rp-fair">{cmp.fairnessNote}</p>
            {cmp.twinChecks.length ? (
              <p className="rp-fair">
                Judged under two categories and shown once in the tables:{" "}
                {cmp.twinChecks.map((t) => `${t.title} (also scored as ${t.sameAs})`).join("; ")}.
              </p>
            ) : null}
          </section>
        ) : null}

        {doc.competitors.length ? (
          <section id="peers" aria-labelledby="peers-h" className="rp-section">
            <h2 id="peers-h">Who we compared, and why</h2>
            <p className="rp-lede">
              Peers are chosen for how alike they are to {doc.subject.name}: what they sell, where, to whom, and how.{" "}
              {doc.competitors.every((c) => c.origin === "analyst")
                ? "Each was checked by an analyst before it was used."
                : doc.competitors.every((c) => c.origin !== "auto")
                  ? "Each was chosen by a person from its public pages. None was found automatically, and none has had a separate analyst review."
                  : "Each is labelled with who chose it: an analyst, an operator, or automatic discovery."}
            </p>
            <ul className="rp-peers">
              {doc.competitors.map((c) => (
                <li key={c.key} className="rp-peer">
                  <h3>
                    {c.name}
                    {c.strongestComparable && overallComparable ? <span className="rp-chip">Highest score on shared checks</span> : null}
                  </h3>
                  <p className="rp-peer__meta">
                    {safeHref(c.url) ? (
                      <a href={safeHref(c.url)} rel="noopener noreferrer nofollow">
                        {c.domain}
                      </a>
                    ) : (
                      c.domain
                    )}
                    <span aria-hidden="true"> · </span>
                    {classLabel(c.class, c.searchMeasured)}
                    <span aria-hidden="true"> · </span>
                    {pct(c.relevance)} alike{c.relevanceCoverage !== undefined && c.relevanceCoverage < 0.6 ? `, on the ${pct(c.relevanceCoverage)} of factors that could be measured` : ""}
                    <span aria-hidden="true"> · </span>
                    {c.origin === "auto" ? "Found automatically" : c.origin === "operator" ? "Chosen by an operator" : "Chosen by an analyst"}
                  </p>
                  <p>{c.rationale}</p>
                  {c.notComparableReason ? <p className="rp-note rp-note--limitation">Not compared: {c.notComparableReason}</p> : null}
                  <details className="rp-twin" {...(expandAll ? { open: true } : {})}>
                    <summary>How alike are they</summary>
                    <table className="rp-table">
                      <caption className="rp-sr">How alike {c.name} is to {doc.subject.name}</caption>
                      <thead>
                        <tr>
                          <th scope="col">Factor</th>
                          <th scope="col">Weight</th>
                          <th scope="col">Match</th>
                          <th scope="col">Basis</th>
                        </tr>
                      </thead>
                      <tbody>
                        {c.breakdown.map((b) => (
                          <tr key={b.id}>
                            <th scope="row">{b.label}</th>
                            <td>{b.score === null ? `${b.weight}% (left out)` : `${b.weight}%`}</td>
                            <td>{b.score === null ? NOT_MEASURED : pct(b.score)}</td>
                            <td>{b.note}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {c.sources.length ? (
                      <p className="rp-sources">
                        Checked: {c.sources.map((s, i) => (
                          <span key={s.url + i}>
                            {i ? "; " : ""}
                            {s.title ?? s.url} ({dateText(s.retrievedAt)})
                          </span>
                        ))}
                      </p>
                    ) : null}
                  </details>
                </li>
              ))}
            </ul>
            <NoticeList notices={comparisonNotes} />
            {cmp?.notComparable.length ? (
              <ul className="rp-notes">
                {cmp.notComparable.map((n) => (
                  <li key={n.key} className="rp-note rp-note--limitation">
                    {n.label} was not compared. {n.reason}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}

        {hasPeers && cmp ? (
          <section id="checks" aria-labelledby="checks-h" className="rp-section">
            <h2 id="checks-h">Check by check</h2>
            <div className="rp-two">
              <div>
                <h3>Where you lead</h3>
                {cmp.leads.length ? (
                  <ul className="rp-list">
                    {cmp.leads.map((l) => (
                      <li key={l.ruleId}>
                        <strong>{l.title}.</strong> <span className="rp-vs">{Math.round(Math.abs(l.delta) * 100)} points ahead of {endSentence(l.bestPeerName)}</span>
                        <span className="rp-vs__row"><span>{doc.subject.name}:</span> {l.subjectResult}</span>
                        <span className="rp-vs__row"><span>{l.bestPeerName}:</span> {l.bestPeerResult}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No check was clearly ahead of every peer.</p>
                )}
              </div>
              <div>
                <h3>Where you trail</h3>
                {cmp.trails.length ? (
                  <ul className="rp-list">
                    {cmp.trails.map((l) => (
                      <li key={l.ruleId}>
                        <strong>{l.title}.</strong> <span className="rp-vs">{Math.round(Math.abs(l.delta) * 100)} points behind {endSentence(l.bestPeerName)}</span>
                        <span className="rp-vs__row"><span>{doc.subject.name}:</span> {l.subjectResult}</span>
                        <span className="rp-vs__row"><span>{l.bestPeerName}:</span> {l.bestPeerResult}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No check was clearly behind the best peer.</p>
                )}
              </div>
            </div>
            <p className="rp-fair">{cmp.ties} checks were level with the best peer.</p>
            <Heatmap comparison={cmp} categoryLabels={catLabels} caption="Every shared check, biggest gaps first" {...(expandAll ? { expandAll } : {})} />
            {cmp.excluded.length ? (
              <details className="rp-twin" {...(expandAll ? { open: true } : {})}>
                <summary>{cmp.excluded.length} checks left out of the comparison</summary>
                <ul className="rp-list">
                  {cmp.excluded.map((x, i) => (
                    <li key={i}>
                      <strong>{x.title}.</strong> {x.reason}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>
        ) : null}

        {doc.opportunityMap?.length ? (
          <section id="focus" aria-labelledby="focus-h" className="rp-section">
            <h2 id="focus-h">Where to focus first</h2>
            <p className="rp-lede">Ranked by what it would change for customers, how easy it is to do, how much it sets you apart from peers, and how much it matters in your market.</p>
            <PriorityBars points={doc.opportunityMap} categoryLabels={catLabels} caption="Priority, 0 to 100" {...(expandAll ? { expandAll } : {})} />
            {falls.length ? (
              <>
                <h3 className="rp-h3">What the checks found</h3>
                <ul className="rp-finds">
                  {falls.map((f) => (
                    <li key={f.ruleId}>
                      <p className="rp-finds__head">
                        <SeverityTag severity={f.severity} />
                        <strong>{f.title}</strong>
                        <span className="rp-finds__cat">{catLabels[f.category] ?? f.category}</span>
                      </p>
                      {f.measuredLabel ? (
                        <p className="rp-finds__measured">
                          <span>Result:</span> {f.measuredLabel}
                        </p>
                      ) : null}
                      {f.recommendation ? <p>{f.recommendation}</p> : null}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </section>
        ) : null}

        {doc.performance ? (
          <section id="performance" aria-labelledby="perf-h" className="rp-section">
            <h2 id="perf-h">How fast the site loads</h2>
            {doc.performance.lab.length ? (
              <div className="rp-scroll" role="region" aria-label="Speed measurements, scrolls sideways on small screens" tabIndex={0}>
                <table className="rp-table rp-table--wide">
                  <caption className="rp-sr">Lab speed measurements</caption>
                  <thead>
                    <tr>
                      <th scope="col">Site</th>
                      <th scope="col">Device</th>
                      <th scope="col">Performance</th>
                      <th scope="col">Largest content (ms)</th>
                      <th scope="col">Layout shift</th>
                      <th scope="col">Blocking time (ms)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {doc.performance.lab.map((l, i) => (
                      <tr key={`${l.siteKey}-${l.device}-${i}`}>
                        <th scope="row">{l.siteLabel}</th>
                        <td>{l.device === "mobile" ? "Mobile" : "Desktop"}</td>
                        <td>{scoreText(l.performance)}</td>
                        <td>{l.lcpMs === null ? NOT_MEASURED : Math.round(l.lcpMs)}</td>
                        <td>{l.cls === null ? NOT_MEASURED : l.cls.toFixed(2)}</td>
                        <td>{l.tbtMs === null ? NOT_MEASURED : Math.round(l.tbtMs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="rp-note rp-note--limitation">Speed could not be measured in this run. No figure is shown rather than a guess.</p>
            )}
            <p>{doc.performance.labNote}</p>
            <p>{doc.performance.fieldNote}</p>
            <p>{doc.performance.accessibilityNote}</p>
          </section>
        ) : null}

        {gallery?.length ? (
          <section id="screens" aria-labelledby="screens-h" className="rp-section">
            <h2 id="screens-h">Side by side</h2>
            <p className="rp-lede">The top of each home page as it appeared when the analysis loaded it, including any pop-up that was showing.</p>
            <ul className="rp-gallery">
              {gallery.map((g) => (
                <li key={g.key} className={g.role === "subject" ? "rp-shot rp-shot--subject" : "rp-shot"}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={g.src} alt={g.caption} width={g.width} height={g.height} loading="lazy" decoding="async" />
                  <p>
                    <strong>{g.siteLabel}</strong>
                    <span>{g.device === "mobile" ? "Mobile" : "Desktop"}</span>
                  </p>
                </li>
              ))}
            </ul>
            {galleryNote ? <p className="rp-note rp-note--limitation">{galleryNote}</p> : null}
          </section>
        ) : null}

        {doc.roadmap?.length ? (
          <section id="roadmap" aria-labelledby="roadmap-h" className="rp-section">
            <h2 id="roadmap-h">Growth roadmap</h2>
            <p className="rp-lede">Each step is tied to something measured above. Where a small fix does the job, that is what we recommend.</p>
            <NoticeList notices={roadmapNotes} />
            {[...doc.roadmap]
              .sort((a, b) => BUCKET_ORDER.indexOf(a.bucket) - BUCKET_ORDER.indexOf(b.bucket))
              .map((b) => (
                <div key={b.bucket} className="rp-bucket">
                  <h3>{b.label}</h3>
                  <p className="rp-bucket__desc">{b.description}</p>
                  {b.items.slice(0, FULL_CARDS).map((r) => (
                    <Recommendation key={r.id} r={r} />
                  ))}
                  {b.items.length > FULL_CARDS ? (
                    <div className="rp-more">
                      <p className="rp-more__head">{b.items.length - FULL_CARDS} more in this group</p>
                      {b.items.slice(FULL_CARDS).map((r) => (
                        <details key={r.id} className="rp-twin rp-fold" {...(expandAll ? { open: true } : {})}>
                          <summary>
                            {r.title}
                            <span className="rp-fold__tag">{EFFORT_LABELS[r.effort]}</span>
                          </summary>
                          <Recommendation r={r} />
                        </details>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
          </section>
        ) : null}

        <section id="method" aria-labelledby="method-h" className="rp-section">
          <h2 id="method-h">Method and limits</h2>
          <p>
            Scores follow the {doc.methodology.name}, version {doc.methodology.version}. Every score is calculated by fixed rules from measurements. No AI model sets a score.{" "}
            {safeHref(doc.methodology.url) || doc.methodology.url.startsWith("/") ? <a href={doc.methodology.url}>Read the full method</a> : null}
          </p>
          <p>{doc.methodology.profileRationale}</p>
          <div className="rp-two">
            <div>
              <h3>What counts, and how much</h3>
              <table className="rp-table">
                <caption className="rp-sr">Score weights</caption>
                <thead>
                  <tr>
                    <th scope="col">Category</th>
                    <th scope="col">Share of the score</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.methodology.weights.map((w) => (
                    <tr key={w.id}>
                      <th scope="row">{w.label}</th>
                      <td>{w.weight}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <h3>What the bands mean</h3>
              <table className="rp-table">
                <caption className="rp-sr">Score bands</caption>
                <thead>
                  <tr>
                    <th scope="col">From</th>
                    <th scope="col">Band</th>
                  </tr>
                </thead>
                <tbody>
                  {[...doc.methodology.bands].sort((a, b) => b.min - a.min).map((b) => (
                    <tr key={b.id}>
                      <th scope="row">{b.min}</th>
                      <td>{b.label}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <h3 className="rp-h3">What we could not measure</h3>
          <ul className="rp-list">
            {doc.limitations.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
          <NoticeList notices={otherNotes} />

          {doc.scope.testConditions.length ? (
            <>
              <h3 className="rp-h3">Test conditions</h3>
              <ul className="rp-list">
                {doc.scope.testConditions.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
            </>
          ) : null}

          <p>
            Data in this report: {doc.dataModes.map((m) => MODE_LABELS[m]).join(", ") || "none"}.
          </p>

          {doc.evidence.length ? (
            <details className="rp-twin" {...(expandAll ? { open: true } : {})}>
              <summary>Evidence behind the findings ({doc.evidence.length})</summary>
              <ul className="rp-evidence">
                {doc.evidence.map((e) => (
                  <li key={e.id}>
                    <strong>{e.label}</strong> <span>{MODE_LABELS[e.mode]}, {dateText(e.collectedAt)}, {e.provider}</span>
                    {e.excerpt ? <p>{e.excerpt}</p> : null}
                    {safeHref(e.url) ? (
                      <a href={safeHref(e.url)} rel="noopener noreferrer nofollow">
                        {e.url}
                      </a>
                    ) : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </section>
      </main>

      <footer className="rp-foot">
        <p>
          Prepared by Kija Creative with {PRODUCT_NAME}, {dateText(doc.generatedAt)}. This is a point-in-time measurement of public pages. Sites change, so figures here describe the day they were taken.
        </p>
      </footer>
    </div>
  );
}
