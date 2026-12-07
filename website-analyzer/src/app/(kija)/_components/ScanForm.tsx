"use client";

import { useActionState } from "react";
import { startScanAction, type ScanFormState } from "../actions";

/**
 * The analyzer's one input. A single field and a single button, no account.
 * The error appears next to the field and is announced to screen readers.
 */
export function ScanForm({ id = "scan" }: { id?: string }) {
  const [state, action, pending] = useActionState<ScanFormState, FormData>(startScanAction, {});
  const errorId = `${id}-error`;
  return (
    <form action={action} className="gi-scan" noValidate>
      <label htmlFor={`${id}-url`} className="gi-scan__label">
        Your website address
      </label>
      <div className="gi-scan__row">
        <input
          id={`${id}-url`}
          name="url"
          type="text"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="yourbusiness.com"
          required
          maxLength={2048}
          aria-invalid={state.error ? true : undefined}
          aria-describedby={state.error ? errorId : `${id}-fine`}
        />
        <input type="text" name="company" tabIndex={-1} autoComplete="off" className="gi-hp" aria-hidden="true" />
        <button type="submit" className="gi-btn" disabled={pending}>
          {pending ? "Starting" : "Analyze My Website"}
        </button>
      </div>
      {state.error ? (
        <p id={errorId} role="alert" className="gi-scan__error">
          {state.error}
        </p>
      ) : null}
      <p id={`${id}-fine`} className="gi-scan__fine">
        Free, with no account. We read only your public pages, and your report is private to you.
      </p>
    </form>
  );
}
