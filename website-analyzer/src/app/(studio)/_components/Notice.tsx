import { noticeFor } from "../_lib/notices";

/** The confirmation after an action, if the address carries a known notice code. Announced to screen readers. */
export function Notice({ code }: { code: unknown }) {
  const text = noticeFor(code);
  return text ? <p role="status" className="st-note st-note--good st-note--page">{text}</p> : null;
}
