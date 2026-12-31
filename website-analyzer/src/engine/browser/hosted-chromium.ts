import { createRequire } from "node:module";
import { unavailable } from "../core/provenance";
import type { BrowserAuditProvider } from "../providers/types";

/**
 * Chromium for a host that has no browser of its own (Vercel). @sparticuz/chromium carries a compressed build and unpacks
 * it into /tmp the first time executablePath() is called, so that call belongs in after() work and never while a module
 * loads. Like playwright-core, the package is loaded by name at run time, so no bundler pulls the binary into app code.
 * Called only from the public scan's after() work, and only when GI_PUBLIC_BROWSER is 1.
 */

/** The public Quick Scan's browser checks. Off unless exactly "1", so an unset variable leaves the scan as it was. */
export function publicBrowserEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.GI_PUBLIC_BROWSER === "1";
}

export type HostedChromium = { executablePath: string; args: string[] };

type SparticuzChromium = { executablePath(input?: string): Promise<string>; args: string[] };

// The unpack is shared by every caller in this process, so two cold starts at once cannot race on the same /tmp files.
// A failure clears it, so a later call tries again.
let inflight: Promise<HostedChromium> | undefined;

/** Unpacks the hosted Chromium if needed and returns where it is, with the arguments the package recommends. */
export function resolveHostedChromium(): Promise<HostedChromium> {
  inflight ??= unpackHostedChromium().catch((err: unknown) => {
    inflight = undefined;
    throw err;
  });
  return inflight;
}

async function unpackHostedChromium(): Promise<HostedChromium> {
  const mod = createRequire(import.meta.url)("@sparticuz/chromium") as SparticuzChromium & { default?: SparticuzChromium };
  const chromium = mod.default ?? mod;
  const executablePath = await chromium.executablePath();
  return { executablePath, args: [...chromium.args] };
}

/**
 * Stands in for the browser when the hosted Chromium could not start. It reports itself as configured so that each check is
 * attempted, and each check comes back unavailable with the reason. The gap then says the hosted browser could not start,
 * instead of naming a setting (CHROME_PATH) that is not the fix on this host.
 */
export function unstartedHostedBrowser(reason: string): BrowserAuditProvider {
  const id = "hosted-chromium";
  const message = `The hosted browser could not start: ${reason}`;
  return {
    status: () => ({
      id,
      label: "Hosted Chromium (@sparticuz/chromium)",
      capability: "lighthouse",
      configured: true,
      missing: [],
      paid: false,
      costModel: "Free: runs on our own worker in the hosted Chromium.",
      docs: "https://github.com/Sparticuz/chromium",
    }),
    lighthouse: async () => unavailable(id, "unsupported", message),
    accessibility: async () => unavailable(id, "unsupported", message),
    screenshot: async () => unavailable(id, "unsupported", message),
  };
}
