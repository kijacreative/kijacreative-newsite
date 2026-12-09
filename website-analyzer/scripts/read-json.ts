import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

/** Reads a JSON file, transparently handling a gzip-compressed snapshot (*.gz). */
export function readJson<T>(path: string): T {
  const raw = readFileSync(path);
  return JSON.parse((path.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8")) as T;
}
