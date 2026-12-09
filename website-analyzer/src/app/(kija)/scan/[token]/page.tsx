import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ReportView } from "@/components/report/ReportView";
import { dateText } from "@/components/report/format";
import { getEngineDb } from "@/engine/db/runtime";
import { getScanStatus, loadScanReport } from "@/engine/scan/service";
import "@/styles/kija-viz-tokens.css";
import "@/components/report/report.css";
import { ScanProgress } from "./ScanProgress";

// Every visit reads the database, and the page must never be cached or indexed: it is one visitor's private result.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your website report", robots: { index: false, follow: false, nocache: true } };

export default async function ScanPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const now = new Date();
  const db = await getEngineDb();
  const status = await getScanStatus(db, token, now);
  if (!status || status.state === "expired") notFound();

  if (status.state === "failed") {
    return (
      <main id="main" className="gi-wrap gi-progress">
        <p className="gi-eyebrow">Your analysis</p>
        <h1 className="gi-h1">We could not finish this one</h1>
        <p className="gi-lede">{status.failure ?? "The analysis could not be completed."}</p>
        <p className="gi-fine">Nothing was guessed or filled in. If the site was down or blocking visitors when we tried, it is worth trying again once that is fixed.</p>
        <p>
          <Link className="gi-btn" href="/">
            Try another address
          </Link>
        </p>
      </main>
    );
  }

  if (status.state !== "done") {
    return (
      <main id="main">
        <ScanProgress token={token} initial={{ state: status.state, message: status.message, steps: status.steps }} />
      </main>
    );
  }

  const result = await loadScanReport(db, token, now);
  if (!result) notFound();
  return (
    <>
      {result.cachedFrom ? (
        <p className="gi-cached">
          This result was produced on {dateText(result.cachedFrom)}. A recent result for the same website is reused for 24 hours, so we do not read a site again and again.
        </p>
      ) : null}
      <ReportView doc={result.report} />
      <section className="gi-wrap gi-next" aria-labelledby="next-h">
        <h2 id="next-h" className="gi-h2">
          Want to see how you compare?
        </h2>
        <p>
          This is a Quick Scan of your own site. A Competitive Analysis puts you next to like-for-like competitors, check by check, and a Growth Roadmap turns the findings into a plan with the smallest fix that does the job.
        </p>
        <p>
          <a className="gi-btn" href="https://kijacreative.com" rel="noopener">
            Talk to Kija Creative
          </a>
        </p>
        <p className="gi-fine">This page is private to you and closes on {dateText(result.expiresAt)}.</p>
      </section>
    </>
  );
}
