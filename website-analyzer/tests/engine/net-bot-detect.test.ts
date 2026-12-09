import { describe, expect, it } from "vitest";
import { detectBotChallenge, type BotVendor } from "@/engine/net/bot-detect";

type Case = { name: string; status: number; headers?: Record<string, string | string[]>; body?: string; vendor: BotVendor };

const CHALLENGES: Case[] = [
  { name: "cloudflare cf-mitigated header", status: 403, headers: { "cf-mitigated": "challenge" }, vendor: "cloudflare" },
  { name: "cloudflare cf-mitigated header in odd case", status: 403, headers: { "CF-Mitigated": "Challenge" }, vendor: "cloudflare" },
  { name: "cloudflare Just a moment 403", status: 403, body: "<html><head><title>Just a moment...</title></head><body>Checking</body></html>", vendor: "cloudflare" },
  { name: "cloudflare Just a moment 503", status: 503, body: "<title>Just a moment...</title>", vendor: "cloudflare" },
  { name: "cloudflare Just a moment served with 200", status: 200, body: "<title>Just a moment...</title>", vendor: "cloudflare" },
  { name: "cloudflare Attention Required", status: 403, body: "<title>Attention Required! | Cloudflare</title><body>Sorry, you have been blocked</body>", vendor: "cloudflare" },
  { name: "cloudflare challenge options object", status: 200, body: "<script>window._cf_chl_opt={cvId:'3'};</script>", vendor: "cloudflare" },
  { name: "cloudflare challenge form token", status: 403, body: "<form action='/?__cf_chl_f_tk=abc'>", vendor: "cloudflare" },
  { name: "cloudflare cf-chl marker", status: 403, body: "<div class='cf-chl-widget'>", vendor: "cloudflare" },
  {
    name: "cloudflare error page with ray id",
    status: 403,
    headers: { server: "cloudflare", "cf-ray": "8abc-SJC" },
    body: "<title>Access denied</title><span>Cloudflare Ray ID: <strong>8abc</strong></span>",
    vendor: "cloudflare",
  },
  { name: "akamai reference page", status: 403, body: "<TITLE>Access Denied</TITLE>You don't have permission. Reference&#32;&#35;18&#46;2b3c.1700 https://errors.edgesuite.net/18.2b3c", vendor: "akamai" },
  { name: "akamai access denied with server header", status: 403, headers: { server: "AkamaiGHost" }, body: "<title>Access Denied</title>", vendor: "akamai" },
  { name: "akamai bot manager challenge", status: 200, body: "<script src='/_sec/cp_challenge/ak-challenge-3-3.htm'></script>", vendor: "akamai" },
  { name: "perimeterx captcha div", status: 403, body: "<div id=\"px-captcha\"></div><script src='https://captcha.px-cdn.net/PXabc/captcha.js'></script>", vendor: "perimeterx" },
  { name: "perimeterx press and hold", status: 403, body: "<p>Press &amp; Hold to confirm you are a human (and not a bot).</p>", vendor: "perimeterx" },
  { name: "perimeterx block title", status: 403, body: "<title>Access to this page has been denied</title>", vendor: "perimeterx" },
  { name: "datadome captcha delivery", status: 403, body: "<script>var dd={'host':'geo.captcha-delivery.com'}</script>", vendor: "datadome" },
  { name: "datadome cid header", status: 403, headers: { "x-datadome-cid": "AHrlqAAAAAMA" }, vendor: "datadome" },
  { name: "datadome block page", status: 403, body: "<html>Blocked by DataDome</html>", vendor: "datadome" },
  { name: "imperva incident id 403", status: 403, body: "Request unsuccessful. Incapsula incident ID: 814000330-1", vendor: "imperva" },
  { name: "imperva incident id 200", status: 200, body: "Request unsuccessful. Incapsula incident ID: 814000330-1", vendor: "imperva" },
  { name: "imperva tiny resource interstitial", status: 200, body: "<html><iframe src=\"/_Incapsula_Resource?SWUDNSAI=31\"></iframe></html>", vendor: "imperva" },
  { name: "imperva pardon our interruption", status: 200, body: "<title>Pardon Our Interruption</title><p>made us think you were a bot</p>", vendor: "imperva" },
  { name: "sucuri firewall page", status: 403, body: "<title>Sucuri WebSite Firewall - Access Denied</title>", vendor: "sucuri" },
  { name: "sucuri headers", status: 403, headers: { "x-sucuri-id": "15016", server: "Sucuri/Cloudproxy" }, body: "Forbidden", vendor: "sucuri" },
  { name: "hcaptcha on 403", status: 403, body: "<div class=\"h-captcha\" data-sitekey=\"x\"></div>", vendor: "hcaptcha" },
  { name: "hcaptcha on 429", status: 429, body: "<script src='https://hcaptcha.com/1/api.js'></script>", vendor: "hcaptcha" },
  { name: "recaptcha on 429", status: 429, body: "<div class=\"g-recaptcha\"></div>", vendor: "recaptcha" },
  { name: "recaptcha on 403", status: 403, body: "<script src='https://www.google.com/recaptcha/api.js'></script>", vendor: "recaptcha" },
  { name: "generic captcha text on 403", status: 403, body: "<p>Please solve the CAPTCHA to continue</p>", vendor: "generic" },
  { name: "google unusual traffic page", status: 429, body: "Our systems have detected unusual traffic from your computer network.", vendor: "generic" },
  { name: "generic verify you are human on 503", status: 503, body: "<h1>Verify you are human</h1>", vendor: "generic" },
  { name: "generic are you a robot on 403", status: 403, body: "Are you a robot?", vendor: "generic" },
  { name: "small captcha interstitial served with 200", status: 200, body: "<html><title>Are you a robot?</title><div class=\"g-recaptcha\"></div></html>", vendor: "recaptcha" },
  { name: "small hcaptcha interstitial served with 200", status: 200, body: "<html><title>Security check</title><div class=\"h-captcha\"></div></html>", vendor: "hcaptcha" },
  { name: "small generic verification page served with 200", status: 200, body: "<html><title>Verify you are human</title><p>Please verify you are human</p></html>", vendor: "generic" },
];

describe("detectBotChallenge recognises challenges and block pages", () => {
  it.each(CHALLENGES)("$name", ({ status, headers, body, vendor }) => {
    const result = detectBotChallenge({ status, headers: headers ?? {}, bodySnippet: body });
    expect(result.challenged).toBe(true);
    expect(result.vendor).toBe(vendor);
    expect(result.signal).toBeTruthy();
  });
});

describe("detectBotChallenge does not cry wolf", () => {
  const bigPage = (extra: string, title = "Contact us") => `<html><head><title>${title}</title></head><body>${"<p>lorem ipsum dolor sit amet</p>".repeat(2000)}${extra}</body></html>`;

  const CLEAN: Array<[string, number, string]> = [
    ["a normal page", 200, "<html><title>Home</title><body>Welcome</body></html>"],
    ["a contact form with a reCAPTCHA widget", 200, bigPage('<div class="g-recaptcha" data-sitekey="k"></div><script src="https://www.google.com/recaptcha/api.js"></script>')],
    ["a small contact page with a reCAPTCHA widget and an ordinary title", 200, '<html><title>Contact us</title><div class="g-recaptcha"></div></html>'],
    ["a page with an hCaptcha widget", 200, bigPage('<div class="h-captcha"></div>')],
    ["a Cloudflare page that only carries the passive detection script", 200, '<html><title>Shop</title><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></html>'],
    ["a blog post about captchas", 200, "<html><title>Why captchas annoy people</title><p>A captcha is a puzzle.</p></html>"],
    ["a Turnstile login form", 200, '<html><title>Sign in</title><div class="cf-turnstile"></div></html>'],
    ["a plain 404", 404, "<html><title>Not found</title>Not found</html>"],
    ["a plain 410", 410, "Gone"],
    ["a plain 500", 500, "<h1>Internal Server Error</h1>"],
    ["a plain 503", 503, "<h1>Service Unavailable</h1>"],
    ["a plain 403", 403, "<h1>Forbidden</h1>"],
    ["a plain 429", 429, "Too Many Requests"],
    ["a plain 401", 401, "Unauthorized"],
    ["an empty body", 200, ""],
  ];
  it.each(CLEAN)("%s", (_name, status, body) => {
    expect(detectBotChallenge({ status, headers: {}, bodySnippet: body })).toEqual({ challenged: false });
  });

  it("does not treat a Cloudflare-served ordinary 200 as a challenge", () => {
    expect(detectBotChallenge({ status: 200, headers: { server: "cloudflare", "cf-ray": "abc", "cf-cache-status": "HIT" }, bodySnippet: "<title>Home</title>" }).challenged).toBe(false);
  });

  it("does not treat datadome or incapsula cookies on a normal page as a challenge", () => {
    const headers = { "set-cookie": ["datadome=abc; Path=/", "visid_incap_123=xyz"], "x-iinfo": "7-1-2 NNNN" };
    expect(detectBotChallenge({ status: 200, headers, bodySnippet: "<title>Home</title>" }).challenged).toBe(false);
  });

  it("copes with missing input fields", () => {
    expect(detectBotChallenge({ status: 200, headers: {} })).toEqual({ challenged: false });
    expect(detectBotChallenge({ status: 200, headers: { a: undefined } })).toEqual({ challenged: false });
  });

  it("only examines the first 64 KiB of the snippet", () => {
    const body = `${"x".repeat(70_000)}<title>Just a moment...</title>`;
    expect(detectBotChallenge({ status: 403, headers: {}, bodySnippet: body }).challenged).toBe(false);
  });

  it("uses the reported body size to tell a tiny incapsula shell from a large page", () => {
    const snippet = '<script src="/_Incapsula_Resource?x=1"></script>';
    expect(detectBotChallenge({ status: 200, headers: {}, bodySnippet: snippet, bodyBytes: 500 }).challenged).toBe(true);
    expect(detectBotChallenge({ status: 200, headers: {}, bodySnippet: snippet, bodyBytes: 500_000 }).challenged).toBe(false);
  });
});
