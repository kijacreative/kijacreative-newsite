import { esc } from './layout.js';
import { site } from '../data/site.js';

/* The website analyzer's frame, shared by every place it appears: the home page (src/pages/home-b.js), the Signal Test
   page (src/pages/capture.js) and the website-check landing page (src/pages/website-check.js). See site.analyzer in
   src/data/site.js: the frame is opt-in, so every caller asks analyzerOn() first and emits nothing when it is false.

   The slot reserves the frame's height at the default text size, so nothing moves when the frame appears. The plain
   link stays until the loader reports the form is ready (it sets data-kgi-ready on the mount), so a loader that never
   runs, or a frame that is refused or down, still leaves a way in instead of a hole or a browser error box.

   A page has exactly one slot: the mount id and the loader's data-target are fixed, and scripts/check.mjs holds every
   placement to that. The class names keep the home page's .kb-analyzer prefix because the styles are shared. */
export const analyzerOn = () => site.analyzer.enabled;

/* The one description of what the report is, used by every placement so they cannot drift apart. It says what the public Quick
   Scan reads (its crawl: how a site is built, what search engines can read, how it leads a visitor to act), not what it
   predicts: no rankings, traffic or AI visibility, and no lab speed test (field speed only if a CrUX key is set), which the Quick
   Scan does not measure (website-analyzer/docs/known-limitations.md). */
export const analyzerReport = 'a plain-language report on how your site is built, how search engines read it and how clearly it leads a customer to act, with the evidence behind every finding';

/* `track` is the analytics name of the fallback link, so each placement reports its own clicks. */
export const analyzerSlot = (track) => `<div class="kb-analyzer__slot">
      <div class="kb-analyzer__frame" id="kija-analyzer">
        <a class="k-btn k-btn--primary k-btn--lg kb-analyzer__fallback" href="${esc(site.analyzer.origin)}/" rel="noopener" data-track="${esc(track)}">Analyze my website</a>
      </div>
    </div>`;

/* A classic async script, placed after the slot it fills. It is async, not deferred, on purpose: deferred scripts run in
   document order, and this one sits ahead of the site's own scripts (global.js and the brand quiz among them), so a slow
   or hung analyzer host would hold the whole site's runtime, and the quiz, back for as long as it took. An async script
   waits for nobody and nobody waits for it. It still finds its mount through document.currentScript, which classic
   scripts have whether they are async or not (a module script does not), and the mount is already parsed because the slot
   comes first. */
export const analyzerLoader = () => `<script src="${esc(site.analyzer.origin)}/embed.js" async data-target="kija-analyzer"></script>`;
