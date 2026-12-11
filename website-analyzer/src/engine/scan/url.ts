import { getDomain } from "tldts";

/**
 * Turns whatever a visitor typed into the one address we will analyse, or says why we cannot.
 *
 * This is a courtesy check that gives a clear message early. It is not the security boundary:
 * every request the crawler makes still goes through the network safety layer, which resolves
 * the name, blocks private, loopback, link-local and metadata addresses, validates each redirect
 * and defends against DNS rebinding.
 */

export type ScanUrl = { ok: true; url: string; host: string; domain: string } | { ok: false; message: string };

const MAX_LENGTH = 2048;
const RESERVED_SUFFIXES = ["localhost", "local", "internal", "lan", "home", "corp", "intranet", "private", "test", "example", "invalid", "onion", "arpa"];

export function normaliseScanUrl(input: unknown): ScanUrl {
  if (typeof input !== "string") return { ok: false, message: "Enter your website address." };
  const raw = input.trim();
  if (!raw) return { ok: false, message: "Enter your website address." };
  if (raw.length > MAX_LENGTH) return { ok: false, message: "That address is too long." };
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) return { ok: false, message: "That address contains spaces or hidden characters." };

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return { ok: false, message: "That does not look like a website address." };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, message: "Only http and https addresses can be analysed." };
  if (u.username || u.password) return { ok: false, message: "Enter the address without a username or password." };
  if (u.port) return { ok: false, message: "Only standard web addresses (no custom port) can be analysed." };

  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  // The URL parser has already turned odd forms of an address (decimal, hex, shortened) into dotted form.
  if (host.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return { ok: false, message: "Enter a website name, not an IP address." };
  if (!host.includes(".")) return { ok: false, message: "Enter a full website name such as example.com." };
  const suffix = host.slice(host.lastIndexOf(".") + 1);
  if (RESERVED_SUFFIXES.includes(suffix)) return { ok: false, message: "That address is not a public website." };
  const domain = getDomain(host);
  if (!domain) return { ok: false, message: "That does not look like a public website name." };

  return { ok: true, url: `${u.protocol}//${host}/`, host, domain };
}
