"use client";

import { useActionState, useEffect, useRef, useTransition, type ReactNode } from "react";
import type { FormState } from "../_lib/form-state";

type Props = {
  action: (previous: FormState, formData: FormData) => Promise<FormState>;
  children?: ReactNode;
  submit: string;
  pendingLabel?: string;
  /** "primary" is the one main action on a screen, "quiet" a plain one, "danger" something hard to undo. */
  tone?: "primary" | "quiet" | "danger";
  className?: string;
  /** Asks before a hard-to-undo action runs. */
  confirm?: string;
  /** Empties the fields once the action succeeds (a note or an import). Left alone, a form keeps what was typed. */
  resetOnSuccess?: boolean;
};

/**
 * One form component for every studio action. The server action decides what is allowed; this only shows the result
 * in words, and announces it to screen readers. Works with JavaScript off except for the confirmation question.
 */
export function ActionForm({ action, children, submit, pendingLabel, tone = "quiet", className, confirm, resetOnSuccess = false }: Props) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, {});
  const [, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);

  // React 19 empties every uncontrolled field after a form action, even one the server refused, which would throw away
  // what a person had typed because of one bad number. With JavaScript on, the submit is taken over below so the
  // fields stay; they are cleared only where clearing is wanted (resetOnSuccess) and only when the action worked.
  useEffect(() => {
    if (resetOnSuccess && state.ok && !state.error) formRef.current?.reset();
  }, [state, resetOnSuccess]);

  return (
    <form
      ref={formRef}
      action={formAction}
      className={`st-form ${className ?? ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (confirm && !window.confirm(confirm)) return;
        const data = new FormData(e.currentTarget);
        startTransition(() => formAction(data));
      }}
    >
      {children}
      <div className="st-form__row">
        <button type="submit" className={`st-btn st-btn--${tone}`} disabled={pending}>
          {pending ? (pendingLabel ?? "Working") : submit}
        </button>
      </div>
      <div aria-live="polite" className="st-form__result">
        {state.error ? <p role="alert" className="st-note st-note--bad">{state.error}</p> : null}
        {state.ok ? <p className="st-note st-note--good">{state.ok}</p> : null}
        {state.link ? (
          <p className="st-note st-note--link">
            <span>Copy this link now. It is shown once and cannot be recovered.</span>
            <input readOnly value={state.link} aria-label="Report link" onFocus={(e) => e.currentTarget.select()} />
          </p>
        ) : null}
        {state.details?.length ? (
          <ul className="st-detail-list">
            {state.details.map((d, i) => <li key={i}>{d}</li>)}
          </ul>
        ) : null}
      </div>
    </form>
  );
}
