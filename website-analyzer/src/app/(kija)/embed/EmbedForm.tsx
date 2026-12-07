"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

/**
 * The analyzer's input for the isolated iframe. It starts the scan through the public API and then
 * sends the whole window to the result page: the result is never shown inside the frame, because it
 * is a private page that cannot be framed.
 */
export function EmbedForm() {
  const root = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Tell the host page how tall this frame needs to be, so it never shows a scrollbar or a gap.
  useEffect(() => {
    const el = root.current;
    if (!el || window.parent === window) return;
    const send = () => window.parent.postMessage({ type: "kgi:height", height: Math.ceil(el.getBoundingClientRect().height) }, "*");
    const observer = new ResizeObserver(send);
    observer.observe(el);
    send();
    return () => observer.disconnect();
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (String(data.get("company") ?? "")) return; // the hidden field only a bot fills
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/public/scans", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: String(data.get("url") ?? "") }) });
      const body = (await res.json()) as { resultUrl?: string; message?: string };
      if (!res.ok || !body.resultUrl) {
        setError(body.message ?? "Something went wrong. Please try again.");
        return;
      }
      const target = new URL(body.resultUrl, window.location.origin).href;
      try {
        (window.top ?? window).location.href = target;
      } catch {
        window.open(target, "_blank", "noopener");
      }
    } catch {
      setError("We could not reach the analyzer. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div ref={root} className="gi-embed">
      <form className="gi-scan" onSubmit={onSubmit} noValidate>
        <label htmlFor="embed-url" className="gi-scan__label">
          Your website address
        </label>
        <div className="gi-scan__row">
          <input id="embed-url" name="url" type="text" inputMode="url" autoComplete="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="yourbusiness.com" required maxLength={2048} aria-invalid={error ? true : undefined} aria-describedby={error ? "embed-error" : "embed-fine"} />
          <input type="text" name="company" tabIndex={-1} autoComplete="off" className="gi-hp" aria-hidden="true" />
          <button type="submit" className="gi-btn" disabled={busy}>
            {busy ? "Starting" : "Analyze My Website"}
          </button>
        </div>
        {error ? (
          <p id="embed-error" role="alert" className="gi-scan__error">
            {error}
          </p>
        ) : null}
        <p id="embed-fine" className="gi-scan__fine">
          Free, with no account. We read only your public pages, and your report is private to you.
        </p>
      </form>
    </div>
  );
}
