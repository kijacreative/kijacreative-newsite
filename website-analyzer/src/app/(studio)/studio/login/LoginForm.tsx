"use client";

import { useActionState, useState } from "react";
import type { FormState } from "../../_lib/form-state";
import { loginAction } from "../actions";

/**
 * The sign-in form. React clears a form's fields after its action runs, which would wipe the email after a mistyped
 * password. The email is therefore kept in state; the password is deliberately left to be cleared.
 */
export function LoginForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(loginAction, {});
  const [email, setEmail] = useState("");
  return (
    <form action={action} className="st-form">
      <input type="hidden" name="next" value={next} />
      <label className="st-field">
        <span>Email</span>
        <input name="email" type="email" autoComplete="username" required maxLength={254} autoCapitalize="none" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label className="st-field">
        <span>Password</span>
        <input name="password" type="password" autoComplete="current-password" required maxLength={256} />
      </label>
      <div className="st-form__row">
        <button type="submit" className="st-btn st-btn--primary" disabled={pending}>{pending ? "Signing in" : "Sign in"}</button>
      </div>
      <div aria-live="polite" className="st-form__result">
        {state.error ? <p role="alert" className="st-note st-note--bad">{state.error}</p> : null}
      </div>
    </form>
  );
}
