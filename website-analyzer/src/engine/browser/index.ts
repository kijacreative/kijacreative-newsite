/**
 * Network-isolated headless browser support. Worker code only: nothing in a web
 * request path imports this module, and it loads Playwright and Lighthouse lazily.
 */
export { startGuardedProxy, DEFAULT_PROXY_PORTS, PROXY_REFUSAL_HEADER, type GuardedProxy, type GuardedProxyOptions, type GuardedProxyStats } from "./guarded-proxy";
export { BOT_TOKEN, BrowserUnavailableError, DEVICE_PROFILES, chromiumArgs, findChromium, freeLoopbackPort, launchIsolatedBrowser, shouldDisableSandbox, type DeviceProfile, type IsolatedBrowser, type IsolatedBrowserOptions } from "./launch";
export { compareRender, contentOnlyAfterJs } from "./render-parity";
export { createBrowserAuditProvider, AXE_TAGS, type BrowserAuditOptions, type BrowserAuditProviderWithRender, type RenderedHtml } from "../providers/browser-audit";
