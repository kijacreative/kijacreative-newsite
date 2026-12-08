import type { CategoryId } from "@/engine/scoring/types";
import type { CategoryView, ComparisonView, OpportunityPoint, RankedBar } from "@/engine/reports/types";
import { NOT_MEASURED, rampStep, scoreText } from "./format";

/**
 * Charts for the report. All are plain HTML and CSS: they render on the server, work with no
 * JavaScript, print, and sit in a standalone export. Form: emphasis (the analysed business is the
 * one accent, peers are quiet). Every chart has a table twin, and nothing is carried by color alone.
 */

type Role = "subject" | "peer" | "strongest";

const roleOf = (role: "subject" | "peer", key: string, strongest: string | null): Role => (role === "subject" ? "subject" : key === strongest ? "strongest" : "peer");

// The expanded table scrolls inside its own box, so a wide table never pushes the page sideways on a phone.
const Details = ({ summary, caption, children, open }: { summary: string; caption: string; children: React.ReactNode; open?: boolean }) => (
  <details className="rp-twin" {...(open ? { open: true } : {})}>
    <summary>{summary}</summary>
    <div className="rp-scroll" role="region" aria-label={`${caption}, table, scrolls sideways on small screens`} tabIndex={0}>
      {children}
    </div>
  </details>
);

/* ------------------------------------ legend ------------------------------------ */

export function Legend({ subject, strongest, others }: { subject: string; strongest?: string | null; others: boolean }) {
  return (
    <ul className="rp-legend" aria-label="Chart key">
      <li>
        <span className="rp-mark rp-mark--subject" aria-hidden="true" />
        {subject}
      </li>
      {strongest ? (
        <li>
          <span className="rp-mark rp-mark--strongest" aria-hidden="true" />
          {strongest}, the strongest peer
        </li>
      ) : null}
      {others ? (
        <li>
          <span className="rp-mark rp-mark--peer" aria-hidden="true" />
          Other peers
        </li>
      ) : null}
    </ul>
  );
}

/* ------------------------------ ranked score bars ------------------------------ */

export function RankedScoreBars({ bars, strongestKey, caption, expandAll }: { bars: RankedBar[]; strongestKey: string | null; caption: string; expandAll?: boolean }) {
  const rows = [...bars].sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  const subject = bars.find((b) => b.role === "subject");
  const strongest = bars.find((b) => b.key === strongestKey);
  return (
    <figure className="rp-chart" aria-label={caption}>
      <figcaption>{caption}</figcaption>
      <Legend subject={subject?.label ?? "Analysed site"} strongest={strongest?.label ?? null} others={bars.some((b) => b.role === "peer" && b.key !== strongestKey)} />
      <ol className="rp-bars">
        {rows.map((b) => {
          const role = roleOf(b.role, b.key, strongestKey);
          return (
            <li key={b.key} className={`rp-bar rp-bar--${role}`}>
              <span className="rp-bar__label">{b.label}</span>
              <span className="rp-bar__track" aria-hidden="true">
                {b.value !== null ? <span className="rp-bar__fill" style={{ width: `${Math.max(1, Math.min(100, b.value))}%` }} /> : null}
              </span>
              <span className="rp-bar__value">{scoreText(b.value)}</span>
            </li>
          );
        })}
      </ol>
      <Details summary="View as a table" caption={caption} {...(expandAll ? { open: true } : {})}>
        <table className="rp-table">
          <caption className="rp-sr">{caption}</caption>
          <thead>
            <tr>
              <th scope="col">Site</th>
              <th scope="col">Score on shared checks (0 to 100)</th>
              <th scope="col">Band</th>
              <th scope="col">Rank</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.key}>
                <th scope="row">{b.label}</th>
                <td>{scoreText(b.value)}</td>
                <td>{b.band?.label ?? NOT_MEASURED}</td>
                <td>{b.rank ?? NOT_MEASURED}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Details>
    </figure>
  );
}

/* ------------------------------ category strips ------------------------------ */

export function CategoryStrips({ comparison, categories, caption, expandAll }: { comparison: ComparisonView; categories: CategoryView[]; caption: string; expandAll?: boolean }) {
  const sites = comparison.radar;
  const strongestKey = comparison.strongestPeerKey;
  const subject = sites.find((s) => s.role === "subject");
  const strongest = sites.find((s) => s.key === strongestKey);
  const shown = categories.filter((c) => sites.some((s) => s.values[c.id as CategoryId] !== null && s.values[c.id as CategoryId] !== undefined));
  // A category the comparison had too few shared checks for is "not compared", not "not measured".
  // Only where the analysed site has its own score for it: a category with no data at all is "not measured", as everywhere else.
  const notCompared = new Set(comparison.categoryComparison.filter((c) => !c.compared && c.subjectScored).map((c) => c.id as string));
  const compareText = (v: number | null, withheld: boolean) => (v === null && withheld ? "Not compared" : scoreText(v));
  return (
    <figure className="rp-chart" aria-label={caption}>
      <figcaption>{caption}</figcaption>
      <Legend subject={subject?.label ?? "Analysed site"} strongest={strongest?.label ?? null} others={sites.some((s) => s.role === "peer" && s.key !== strongestKey)} />
      <ul className="rp-strips">
        {shown.map((c) => {
          const marks = sites
            .map((s) => ({ s, v: s.values[c.id as CategoryId] ?? null }))
            .filter((m): m is { s: (typeof sites)[number]; v: number } => m.v !== null)
            // Peers first so the subject is painted on top.
            .sort((a, b) => (a.s.role === "subject" ? 1 : 0) - (b.s.role === "subject" ? 1 : 0));
          const mine = marks.find((m) => m.s.role === "subject")?.v ?? null;
          const peerValues = marks.filter((m) => m.s.role === "peer").map((m) => m.v);
          const range = peerValues.length ? `${Math.round(Math.min(...peerValues))} to ${Math.round(Math.max(...peerValues))}` : null;
          return (
            <li key={c.id} className="rp-strip">
              <span className="rp-strip__label">{c.label}</span>
              <span className="rp-strip__track" role="group" aria-label={`${c.label}: ${marks.map((m) => `${m.s.label} ${Math.round(m.v)}`).join(", ")}`}>
                <span className="rp-strip__tick" style={{ left: "0%" }} aria-hidden="true" />
                <span className="rp-strip__tick" style={{ left: "50%" }} aria-hidden="true" />
                <span className="rp-strip__tick" style={{ left: "100%" }} aria-hidden="true" />
                {marks.map((m) => {
                  const role = roleOf(m.s.role, m.s.key, strongestKey);
                  return (
                    <span key={m.s.key} className={`rp-mark rp-mark--${role} rp-strip__mark`} style={{ left: `${Math.max(0, Math.min(100, m.v))}%` }} tabIndex={0} title={`${m.s.label}: ${Math.round(m.v)}`} aria-label={`${m.s.label}: ${Math.round(m.v)}`} />
                  );
                })}
              </span>
              <span className="rp-strip__value">
                <strong>{scoreText(mine)}</strong>
                {range ? <span className="rp-strip__range">peers {range}</span> : null}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="rp-axis" aria-hidden="true">
        <span>0</span>
        <span>50</span>
        <span>100</span>
      </div>
      <Details summary="View as a table" caption={caption} {...(expandAll ? { open: true } : {})}>
        <table className="rp-table">
          <caption className="rp-sr">{caption}</caption>
          <thead>
            <tr>
              <th scope="col">Category</th>
              {sites.map((s) => (
                <th key={s.key} scope="col">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {categories.map((c) => (
              <tr key={c.id}>
                <th scope="row">{c.label}</th>
                {sites.map((s) => (
                  <td key={s.key}>{compareText(s.values[c.id as CategoryId] ?? null, notCompared.has(c.id))}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Details>
    </figure>
  );
}

/* ---------------------------------- heatmap ---------------------------------- */

type HeatModel = ComparisonView["heatmap"];

function HeatTable({ h, order, categoryLabels, caption }: { h: HeatModel; order: number[]; categoryLabels: Record<string, string>; caption: string }) {
  return (
    <div className="rp-scroll" role="region" aria-label={`${caption}, scrolls sideways on small screens`} tabIndex={0}>
      <table className="rp-heat">
        <caption className="rp-sr">{caption}. Each cell is the check score from 0 to 100.</caption>
        <thead>
          <tr>
            <th scope="col">Check</th>
            {h.cols.map((c) => (
              <th key={c.key} scope="col" className={c.role === "subject" ? "rp-heat__subject" : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {order.map((i) => {
            const r = h.rows[i];
            if (!r) return null;
            return (
              <tr key={r.id}>
                <th scope="row">
                  {r.label}
                  <span className="rp-heat__cat">{categoryLabels[r.category] ?? r.category}</span>
                </th>
                {h.cols.map((c, j) => {
                  const cell = h.cells[i]?.[j];
                  const score = cell?.score ?? null;
                  if (score === null) {
                    return (
                      <td key={c.key} className="rp-heat__nm" title={NOT_MEASURED}>
                        n/m
                      </td>
                    );
                  }
                  return (
                    <td key={c.key} className={`rp-heat__cell rp-seq-${rampStep(score)}`} title={cell?.label ?? undefined}>
                      {Math.round(score * 100)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Every shared check, by site. The checks where the analysed business is furthest behind the best peer come
 * first, so the page opens on what matters; the rest are one click away and nothing is left out.
 */
export function Heatmap({ comparison, categoryLabels, caption, limit = 14, expandAll }: { comparison: ComparisonView; categoryLabels: Record<string, string>; caption: string; limit?: number; expandAll?: boolean }) {
  const h = comparison.heatmap;
  const subjectCol = h.cols.findIndex((c) => c.role === "subject");
  const gap = (i: number): number => {
    const mine = h.cells[i]?.[subjectCol]?.score ?? null;
    const peers = (h.cells[i] ?? []).filter((_, j) => j !== subjectCol).map((c) => c.score).filter((v): v is number => v !== null);
    return mine === null || !peers.length ? -1 : Math.max(...peers) - mine;
  };
  const order = h.rows.map((_, i) => i).sort((a, b) => gap(b) - gap(a) || (h.rows[b]?.weight ?? 0) - (h.rows[a]?.weight ?? 0) || a - b);
  const first = order.slice(0, limit);
  const rest = order.slice(limit);
  return (
    <figure className="rp-chart" aria-label={caption}>
      <figcaption>{caption}</figcaption>
      <p className="rp-scale" aria-hidden="true">
        <span>Weaker</span>
        <span className="rp-scale__ramp" />
        <span>Stronger</span>
        <span className="rp-scale__nm">n/m = not measured on this site</span>
      </p>
      <HeatTable h={h} order={first} categoryLabels={categoryLabels} caption={caption} />
      {rest.length ? (
        <details className="rp-twin" {...(expandAll ? { open: true } : {})}>
          <summary>Show the other {rest.length} checks</summary>
          <HeatTable h={h} order={rest} categoryLabels={categoryLabels} caption={`${caption}, remaining checks`} />
        </details>
      ) : null}
    </figure>
  );
}

/* ------------------------------ opportunity ranking ------------------------------ */

export function PriorityBars({ points, categoryLabels, caption, limit = 8, expandAll }: { points: OpportunityPoint[]; categoryLabels: Record<string, string>; caption: string; limit?: number; expandAll?: boolean }) {
  const rows = [...points].sort((a, b) => b.priority - a.priority).slice(0, limit);
  return (
    <figure className="rp-chart" aria-label={caption}>
      <figcaption>{caption}</figcaption>
      <ol className="rp-bars rp-bars--single">
        {rows.map((p) => (
          <li key={p.key} className="rp-bar rp-bar--subject">
            <span className="rp-bar__label">
              {p.title}
              <span className="rp-bar__sub">{categoryLabels[p.category] ?? p.category}</span>
            </span>
            <span className="rp-bar__track" aria-hidden="true">
              <span className="rp-bar__fill" style={{ width: `${Math.max(1, Math.min(100, p.priority * 100))}%` }} />
            </span>
            <span className="rp-bar__value">{Math.round(p.priority * 100)}</span>
          </li>
        ))}
      </ol>
      <Details summary="View as a table" caption={caption} {...(expandAll ? { open: true } : {})}>
        <table className="rp-table">
          <caption className="rp-sr">{caption}</caption>
          <thead>
            <tr>
              <th scope="col">Opportunity</th>
              <th scope="col">Priority</th>
              <th scope="col">Impact</th>
              <th scope="col">Feasibility</th>
              <th scope="col">Sets you apart</th>
              <th scope="col">Relevance</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.key}>
                <th scope="row">{p.title}</th>
                <td>{Math.round(p.priority * 100)}</td>
                <td>{Math.round(p.impact * 100)}</td>
                <td>{Math.round(p.feasibility * 100)}</td>
                <td>{Math.round(p.differentiation * 100)}</td>
                <td>{Math.round(p.relevance * 100)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Details>
    </figure>
  );
}

/* ----------------------------------- meter ----------------------------------- */

/** One ratio against its limit. The track is a lighter step of the same ramp. */
export function Meter({ value, label }: { value: number | null; label: string }) {
  if (value === null) return <span className="rp-meter rp-meter--none" role="img" aria-label={`${label}: ${NOT_MEASURED}`} />;
  return (
    <span className="rp-meter" role="img" aria-label={`${label}: ${Math.round(value)} out of 100`}>
      <span className="rp-meter__fill" style={{ width: `${Math.max(1, Math.min(100, value))}%` }} />
    </span>
  );
}
