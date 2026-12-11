"use client";

import { ActionForm } from "../../../_components/ActionForm";
import { importLeadsAction } from "./actions";

export function ImportForm() {
  return (
    <ActionForm action={importLeadsAction} submit="Import" pendingLabel="Importing" tone="primary" resetOnSuccess>
      <fieldset className="st-fieldset">
        <legend>Format</legend>
        <label className="st-radio"><input type="radio" name="format" value="csv" defaultChecked /> CSV with a header row (name, website, city, state, phone, industry, tags)</label>
        <label className="st-radio"><input type="radio" name="format" value="json" /> JSON (a list of objects with the same fields)</label>
        <label className="st-radio"><input type="radio" name="format" value="urls" /> Website addresses, one per line</label>
      </fieldset>
      <label className="st-field">
        <span>File (up to 1 MB)</span>
        <input type="file" name="file" accept=".csv,.json,.txt,text/csv,application/json,text/plain" />
      </label>
      <label className="st-field">
        <span>Or paste the list</span>
        <textarea name="text" rows={6} spellCheck={false} />
      </label>
      <label className="st-field">
        <span>Tags to add (optional, comma separated)</span>
        <input name="tags" type="text" maxLength={200} placeholder="boots, texas" />
      </label>
      <p className="st-fine">Duplicates and anyone on the suppression list are skipped. Email addresses are used only to check suppression and are not stored. Importing never contacts anyone.</p>
    </ActionForm>
  );
}
