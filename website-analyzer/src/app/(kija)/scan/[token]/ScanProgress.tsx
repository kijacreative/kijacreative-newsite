"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type Status = { state: "queued" | "running" | "done" | "failed" | "expired"; message: string | null; steps: Array<{ label: string; status: string; message: string | null }> };

const POLL_MS = 2000;
const GIVE_UP_MS = 15 * 60_000;
const STEP_WORDS: Record<string, string> = { pending: "Waiting", leased: "Starting", running: "In progress", succeeded: "Done", unavailable: "Could not be measured", skipped: "Skipped", failed: "Failed", cancelled: "Stopped" };

/**
 * Shows what the job is really doing. The text comes from the stored job steps, so nothing here is an
 * animation or an estimate. When the job finishes, the page reloads into the report.
 */
export function ScanProgress({ token, initial }: { token: string; initial: Status }) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>(initial);
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    const started = Date.now();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const res = await fetch(`/api/v1/public/scans/${token}`, { cache: "no-store", signal: controller.signal });
        if (res.status === 404) return router.refresh();
        if (res.ok) {
          const next = (await res.json()) as Status;
          setStatus(next);
          if (next.state === "done" || next.state === "failed" || next.state === "expired") return router.refresh();
        }
      } catch {
        if (controller.signal.aborted) return;
      }
      if (Date.now() - started > GIVE_UP_MS) return setStalled(true);
      timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [token, router]);

  return (
    <section className="gi-wrap gi-progress" aria-labelledby="progress-h">
      <p className="gi-eyebrow">Your analysis</p>
      <h1 id="progress-h" className="gi-h1">
        Reading your website
      </h1>
      <p className="gi-lede" role="status" aria-live="polite">
        {stalled ? "This is taking longer than expected. Keep this page's address and check back later." : (status.message ?? (status.state === "queued" ? "Waiting to start" : "Starting"))}
      </p>
      <ol className="gi-steps">
        {status.steps.map((s) => (
          <li key={s.label} data-status={s.status}>
            <span className="gi-steps__label">{s.label}</span>
            <span className="gi-steps__state">{s.message && s.status === "running" ? s.message : (STEP_WORDS[s.status] ?? s.status)}</span>
          </li>
        ))}
      </ol>
      <p className="gi-fine">
        This page updates by itself. The address of this page is your private link to the result, and it stays open for seven days, so you can close the tab and come back.
      </p>
      <noscript>
        <p className="gi-fine">JavaScript is off, so this page cannot update itself. Reload it to check on your analysis.</p>
      </noscript>
    </section>
  );
}
