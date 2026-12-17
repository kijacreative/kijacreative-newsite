/* Site-wide constants. Everything a page needs about "the site" lives here. */

/* Where the website analyzer (Kija Signal Test) is deployed. Three pages frame its one-field form: the home page,
   directly below the hero (src/pages/home-b.js); the Signal Test page, /the-kija-method and its A/B variants, where the
   website check is the top row and the brand test the row just below it, with the signal screen beside both
   (src/pages/capture.js); and its own landing page for campaigns, /website-check (src/pages/website-check.js, built
   only when the section is on). The frame itself is shared: src/templates/analyzer.js. The analyzer lives in
   website-analyzer/ and is a separate deployment: this site only points at it.

   The analyzer runs on its own Vercel address, https://kijacreative-analyzer.vercel.app, and the default below points
   there. No custom host name exists for it. If one is added later, change ANALYZER_DEFAULT_ORIGIN, KIJA_ANALYZER_ORIGIN,
   the analyzer's PUBLIC_BASE_URL and BOT_INFO_URL (website-analyzer/src/engine/brand.ts) together. This site's origins must
   be in EMBED_ALLOWED_ORIGINS on the analyzer.

   The section is OPT-IN, so a build that nobody configured for it leaves it out. It is included when
     - KIJA_ANALYZER_ORIGIN names the deployed analyzer (any build: production, GHL fragments, staging, local), or
     - Vercel says this is a preview build (VERCEL_ENV=preview), which uses the default origin so the section can
       be reviewed before it is switched on in production. The analyzer only lets the origins in EMBED_ALLOWED_ORIGINS
       frame it, so on a preview the frame stays hidden and the plain link shows.
   A production build, a local `npm run build` and the dist/ghl fragments built from it all leave it out unless
   KIJA_ANALYZER_ORIGIN is set, so merging this does not by itself switch the section on in production. If the
   host does not expose Vercel's system variables, the answer is "left out", never "included".
   The origin must be https. http is accepted for a loopback address so a local build can be looked at; the analyzer only
   lets https origins frame it (EMBED_ALLOWED_ORIGINS), so from a local http page the frame stays hidden and the plain link
   shows. A production build (VERCEL_ENV=production) requires a public DNS name. */
export const ANALYZER_DEFAULT_ORIGIN = 'https://kijacreative-analyzer.vercel.app';
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
export function analyzerOrigin(raw = process.env.KIJA_ANALYZER_ORIGIN || ANALYZER_DEFAULT_ORIGIN) {
  let u;
  try { u = new URL(raw); } catch { throw new Error(`KIJA_ANALYZER_ORIGIN is not a URL: ${JSON.stringify(raw)}`); }
  const loopback = LOOPBACK.includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) throw new Error(`analyzer origin must be https (or http on a loopback address): ${raw}`);
  if (u.username || u.password) throw new Error('analyzer origin must not carry credentials');
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) throw new Error(`analyzer origin must be a bare origin, without a path: ${raw}`);
  return u.origin;
}
/* A host a visitor's browser can reach on the public internet: a DNS name with a dot, not an IP literal and not a
   reserved or local suffix. Anything else on a production build is a mistake (a staging or loopback address). */
export function isPublicDnsName(host) {
  const h = String(host).toLowerCase().replace(/\.$/, '');
  if (!h.includes('.') || h.startsWith('[') || /^[0-9.]+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return false;
  return !/(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|test|example|invalid|onion|arpa)$/.test(h) && !/(^|\.)example\.(com|net|org)$/.test(h);
}
export function analyzerConfig(env = process.env) {
  const explicit = env.KIJA_ANALYZER_ORIGIN || '';
  const origin = analyzerOrigin(explicit || ANALYZER_DEFAULT_ORIGIN);
  const host = new URL(origin).hostname;
  if (env.VERCEL_ENV === 'production' && !isPublicDnsName(host)) throw new Error(`a production build needs a public host name for the analyzer, not ${host}`);
  return { origin, explicit: Boolean(explicit), enabled: Boolean(explicit) || env.VERCEL_ENV === 'preview' };
}

export const site = {
  name: 'Kija Creative',
  domain: 'kijacreative.com',
  // The one production origin. The apex (kijacreative.com) 308-redirects here at the host, so every canonical, og:url,
  // sitemap entry and JSON-LD id must use this exact origin or search engines get two conflicting preferred URLs.
  // Build absolute page URLs with pageUrl() below, never by string concatenation. `domain` stays the bare display name.
  url: 'https://www.kijacreative.com',
  tagline: 'Make your brand unmissable. Creative direction for what’s next.',
  description:
    'Kija Creative is a Dallas growth partner. We build brand systems, conversion-focused websites and the automation behind them — then run the campaigns that feed them.',
  location: 'Dallas, Texas',
  // Contact details as published on the live site (pulled 2026-11-17).
  email: 'signal@kijacreative.com',
  phone: '+1 480-544-6204',
  phoneHref: 'tel:+14805446204',
  address: { street: '2000 Greenville Ave. #6', city: 'Dallas', region: 'TX', postal: '75206' },
  established: '2022',
  // Name and role as given by the owner. Add a bio or profile link only when the owner supplies it.
  founder: { name: 'Kiel Jared', role: 'Founder', photo: 'people/kiel-jared.webp' },
  // Nobody in the team photo is named: the owner has not said who is who.
  teamPhoto: 'people/kija-team.webp',
  // Brand marks from the live site (wp-uploads). The K mark carries the same offset as the site's split-text motif.
  logo: { mark: '2026/01/Kija-K-Dark-1.png', icon: '2026/01/cropped-Kija-Stacked-Multicolored.png', iconSmall: '2026/01/cropped-Kija-Stacked-Multicolored-270x270.png' },
  // The reel from the live homepage hero. Path is inside wp-uploads (see src/media/README.md).
  heroVideo: { src: '2026/02/02182.mp4', poster: '2026/02/02182-poster.jpg' },
  social: {
    instagram: 'https://www.instagram.com/kijacreative/',
    linkedin: 'https://www.linkedin.com/company/kijacreative/'
  },
  // Calendly is the only booking system. The GHL booking widget was removed
  // 2026-11-18; `ghl.calendarId` below is kept only as a record of the id.
  // These are injected into every page as window.KIJA_LINKS, because the
  // widgets are copied to dist verbatim rather than templated and so cannot
  // import from src/data.
  calendly: {
    consultation: 'https://calendly.com/kiel-kijacreative/free-consultation',
    brandReview: 'https://calendly.com/kiel-kijacreative/free-brand-review'
  },

  // Where every capture path is emailed. Separate from `email`, which is the
  // public address published in the footer.
  notifyEmail: 'kiel@kijacreative.com',

  // Google tag (GA4). null switches it off everywhere, including ProofMail.
  // global.js already routes every KIJA.track() event through window.gtag,
  // so loading this is what turns the existing event names into GA4 events.
  googleTag: 'G-9EFL8T8V5F',

  // Where every capture path posts. Relative works on Vercel, where the
  // function ships with the site. Change to the absolute URL when the pages
  // are pasted into GHL, since the site is then on a different origin.
  leadEndpoint: '/api/lead',

  // The website analyzer's deployed origin and whether the site shows it (home page, Signal Test page, /website-check); see analyzerConfig() above. A getter, so
  // code that only needs other site constants (the lead function) never evaluates it.
  get analyzer() { return analyzerConfig(); },

  // GHL — see CLAUDE.md before changing any of these.
  ghl: {
    locationId: 'pPvsVabo4AEGhFUMtk0e',
    pipelineId: '1jAQxcIIIG1G1cx8c1nG',
    calendarId: 'IvRyDWXB23MJfz0G6ddg'
  },

  // Published in the footer as the Website Design self-demonstration.
  // Update at every deploy from the Lighthouse run — see `npm run vitals`.
  vitals: { lcp: '1.1s', cls: '0.00', inp: '38ms', weight: '184 KB' }
};

/* Absolute public URL for a page on this site: the production origin plus a clean path. "/" stays "/"; every other
   path drops its trailing slash (vercel.json trailingSlash:false). Query strings and hashes are dropped, so tracking
   parameters (utm_*, ?v=, ?offer=) never reach a canonical, og:url or sitemap entry. Incoming requests, campaign links,
   booking links and forms keep their parameters: this only shapes the URLs we declare as preferred. */
export function pageUrl(path = '/') {
  const raw = String(path);
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) throw new Error(`pageUrl() takes a site path, not a URL: ${raw}`);
  let clean = raw.split('#')[0].split('?')[0] || '/';
  if (!clean.startsWith('/')) clean = '/' + clean;
  clean = clean.replace(/\/{2,}/g, '/');
  if (clean !== '/') clean = clean.replace(/\/+$/, '');
  return site.url + clean;
}

/* Stable JSON-LD ids, so every page points at the same business entity instead of declaring a new one. */
export const ids = {
  organization: `${site.url}/#organization`,
  website: `${site.url}/#website`,
  founder: `${site.url}/about#founder`
};
export const orgRef = () => ({ '@id': ids.organization });

export const nav = [
  { label: 'Work', href: '/work' },
  { label: 'Services', href: '/services' },
  { label: 'Packages', href: '/packages' },
  { label: 'About', href: '/about' }
];

export const footerNav = [
  {
    title: 'Work',
    links: [
      { label: 'All projects', href: '/work' },
      { label: 'Oak Cliff Pilates', href: '/work/oak-cliff-pilates' },
      { label: 'Van Country', href: '/work/van-country' },
      { label: 'Mammogram Poster Girls', href: '/work/mammogram-poster-girls' }
    ]
  },
  {
    title: 'Services',
    links: [
      { label: 'Creative Strategy', href: '/services/creative-strategy' },
      { label: 'Brand Development', href: '/services/brand-development' },
      { label: 'Website Design', href: '/services/website-design' },
      { label: 'Marketing Automation', href: '/services/marketing-automation' },
      { label: 'Ongoing Marketing', href: '/services/ongoing-marketing' },
      { label: 'Creative AI Systems', href: '/services/creative-ai-systems' },
      { label: 'Pricing', href: '/pricing' }
    ]
  },
  {
    title: 'Proof of practice',
    links: [
      { label: 'Our brand system', href: '/brand-system' },
      { label: 'What we are running now', href: '/now' },
      // '/oak-cliff-pilates-story' hidden until the OCP relationship wording is confirmed (TRANSFER-REPORT §7)
      { label: 'Insights', href: '/insights' }
    ]
  }
];
