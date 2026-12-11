import { ctaBand, cta } from '../templates/blocks.js';
import { analyzerSlot, analyzerLoader, analyzerReport } from '../templates/analyzer.js';
import { signalScreen } from '../templates/signal-screen.js';
import { esc } from '../templates/layout.js';

/* ==========================================================================
   /website-check — the website analyzer's own page, a landing page for campaigns.
   The form is in the first screen: a compact header says what it is (smaller than the site's usual hero, so the frame
   fits above the fold on a laptop and a phone), the frame is right under it, and everything after is for the visitor
   who wants to know more before typing an address.

   Built only when the analyzer is part of the build (site.analyzer in src/data/site.js, wired in build.mjs): a page
   whose whole point is a form that is not there would be worse than no page. It is noindex and kept out of the sitemap
   on purpose, because it exists to be the destination of campaign links, not to compete with the home page in search.
   To let search engines have it, drop `noindex` below and change scripts/check.mjs on purpose: it holds this page to noindex
   and out of the sitemap (the sitemap check then has to follow whichever way you go).

   Copy rules: say only what the public Quick Scan does today. It reads public pages and scores them with a fixed set of
   rules (website-analyzer/docs/scoring-methodology.md); what it could not measure, the report names as a gap. It does
   not yet measure AI visibility or take a visual design review, and it usually withholds the overall score
   (website-analyzer/docs/known-limitations.md), so this page names no count of areas, promises no score, and gives no
   figures, no timings and nothing about price. It says nothing about what happens to the address typed into the form
   either: that belongs on the site's /privacy and /terms pages, which have to cover the analyzer before it goes live
   (CLAUDE.md, the analyzer paragraph; the analyzer's own privacy page says what it stores). Re-read this page whenever the Quick
   Scan's coverage changes.
   ========================================================================== */

// What a Quick Scan can read from a site's public pages, in plain words: how it is built, how search engines read it, and
// how clearly it leads a customer to act (technical health, search visibility, conversion and journey). Not rankings or
// traffic: the Quick Scan measures neither.
const LOOKS_AT = ['How your pages are built', 'How search engines read your site', 'How clearly you lead a customer to act'];

export function webCheckPage() {
  const body = `
<header class="k-section ks-landing__top">
  <div class="k-wrap">
    <p class="k-eyebrow">Website check</p>
    <h1 class="k-split-text ks-landing__title">Is your website working<br>as hard as you are?</h1>
    <p class="k-lede ks-landing__lede"><b>Start with your address.</b> Get ${analyzerReport}.</p>
  </div>
</header>

<section class="k-section" style="padding-top:0" id="web-test" aria-label="Check your website">
  <div class="k-wrap">
    ${analyzerSlot('cta_webcheck_fallback')}
  </div>
</section>
${analyzerLoader()}

<section class="k-section k-section--line">
  <div class="k-wrap">
    <h2 class="k-label k-label--dim ks-landing__label">How it works</h2>
    <div class="k-steps-row">
      ${[
        ['Enter your address', 'Start the check above and enter your website’s address.'],
        ['We read your public pages', 'It reads the pages a visitor or a search engine can see, and checks them against a fixed set of rules.'],
        ['Read your report', 'Your report opens in the same window: what it found, how serious it is, and the evidence behind each finding.']
      ].map(([t, d], i) => `<div class="k-steps-row__i"><span class="k-steps-row__n">0${i + 1}</span><h3>${esc(t)}</h3><p class="k-dim k-sm">${esc(d)}</p></div>`).join('')}
    </div>
  </div>
</section>

<section class="k-section k-section--line">
  <div class="k-wrap">
    <h2 class="ks-landing__h">What the report looks at.</h2>
    <ul class="ks-areas">
      ${LOOKS_AT.map((a) => `<li>${esc(a)}</li>`).join('\n      ')}
    </ul>
    <p class="k-dim k-sm" style="margin-top:20px;max-width:60ch">Some things need more than a read of your public pages. Where the check could not measure something, the report names the gap and does not guess.</p>
  </div>
</section>

<section class="k-section k-section--line" data-ks-track>
  <div class="k-wrap ks-landing__bridge">
    <div>
      <p class="kb-kicker">The other half</p>
      <h2 class="kb-h2">Your site is one signal. Your brand is the other.</h2>
      <p class="kb-sub kb-sub--sm">The Brand Signal Test shows where your message, look, conversion and consistency are getting lost.</p>
      <div class="k-btns" style="margin-top:28px">
        ${cta({ label: 'Test your brand', href: '/the-kija-method', track: 'cta_webcheck_brand' })}
      </div>
    </div>
    <div>
      ${signalScreen('ks')}
    </div>
  </div>
</section>

${ctaBand({
    title: 'Want a person to<br>read it with you?',
    lede: 'Get a senior set of eyes on your site. Pick a time and we will tell you straight where the opportunity is. Prefer email? signal@kijacreative.com',
    primary: { label: 'Book a call', href: '/book', track: 'cta_webcheck_band_book' },
    secondary: { label: 'See the work', href: '/work', track: 'cta_webcheck_band_work' }
  })}`;

  return {
    path: '/website-check',
    title: 'Website check',
    description: `Get ${analyzerReport}.`,
    body,
    noindex: true,
    scripts: ['/assets/widgets/signal-screen.js'],
    stickySecondary: { label: 'Brand Signal Test', href: '/the-kija-method' }
  };
}
