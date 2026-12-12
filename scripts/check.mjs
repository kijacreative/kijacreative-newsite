#!/usr/bin/env node
/* Pre-launch checks over dist/. Run after `npm run build`. */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { site } from '../src/data/site.js';

const analyzer = site.analyzer;

const dist = 'dist';
async function walk(d, out = []) {
  for (const e of await readdir(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'ghl') await walk(p, out); }
    else if (e.name === 'index.html') out.push(p);
  }
  return out;
}

const files = await walk(dist);
const problems = [];
const add = (f, m) => problems.push(`${f.replace('dist/', '/').replace('/index.html', '') || '/'} — ${m}`);

for (const f of files) {
  const h = await readFile(f, 'utf8');
  const main = (h.match(/<main id="main"[^>]*>([\s\S]*?)<\/main>/) || [])[1] || '';

  if (!/<title>.+<\/title>/.test(h)) add(f, 'missing title');
  if (!/name="description" content=".+"/.test(h)) add(f, 'missing meta description');
  if ((h.match(/<h1/g) || []).length !== 1) add(f, `expected exactly one h1, found ${(h.match(/<h1/g) || []).length}`);
  if (main.length < 600) add(f, `body looks thin (${main.length} chars)`);
  if (/undefined|\[object Object\]|NaN/.test(main)) add(f, 'template leak (undefined/NaN in output)');

  // every image must carry alt text (there are no <img> today — this guards
  // the moment photography lands)
  for (const img of main.match(/<img[^>]*>/g) || []) {
    if (!/\salt=/.test(img)) add(f, 'image without alt text');
  }
  // links that open elsewhere need the security pair
  for (const a of main.match(/<a[^>]*target="_blank"[^>]*>/g) || []) {
    if (!/rel="[^"]*noopener/.test(a)) add(f, 'target=_blank without rel=noopener');
  }
  // the proof standard: mint metric tags must not appear with unverified copy
  if (/k-tag--mint">\s*(up to|approx|~)/i.test(main)) add(f, 'hedged figure in a verified-metric tag');
}

/* The website analyzer is on three pages, in the standalone build and in the GHL fragments alike:
     home page          a section directly below the hero (src/pages/home-b.js)
     Signal Test page   /the-kija-method and its A/B variants: the website check on top, the brand test just below it, the
                        signal screen beside both (testsSplit in src/pages/capture.js)
     /website-check     its own landing page for campaigns, noindex (src/pages/website-check.js)
   It is opt-in (src/data/site.js): a build that was not given KIJA_ANALYZER_ORIGIN and is not a Vercel preview leaves it
   out, and then this check expects it to be absent everywhere, the landing page included. Run the check with the same
   environment as the build; a mismatch fails loudly.
   The markup is read with a small tag tokenizer (quoted attribute values, any case) rather than with patterns over raw
   text, so a word inside an attribute value or an upper-case tag name cannot fool it. */
function tags(html) {
  const out = [];
  // A commented-out section shows nothing, so it must not count as one, and what is inside <script> and <style> is code, not
  // markup: a stray "<" in it must not read as a tag. Both are blanked (not removed, so offsets stay put), in ONE pass so
  // that whichever starts first wins, as in a browser: a "<!--" inside a script is script text, and a <script> inside a
  // comment is comment text. This assumes well-formed comments, which is all the build emits (attribute values are escaped).
  html = html.replace(/<!--[\s\S]*?-->|(<(script|style)(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)(<\/\2\s*>)/gi,
    (m, open, name, body, close) => (open === undefined ? ' '.repeat(m.length) : open + ' '.repeat(body.length) + close));
  out.html = html;
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  for (let m; (m = re.exec(html));) {
    const attrs = {};
    for (const a of m[3].matchAll(/([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      const k = a[1].toLowerCase();
      if (!(k in attrs)) attrs[k] = a[2] ?? a[3] ?? a[4] ?? '';
    }
    out.push({ name: m[2].toLowerCase(), close: m[1] === '/', attrs, start: m.index, end: m.index + m[0].length });
  }
  return out;
}
const classes = (t) => (t.attrs.class || '').split(/\s+/).filter(Boolean);
const decode = (v) => String(v).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

// The extent of an element, from its opening tag to its matching closing tag (same-name elements nest).
function extent(t, el) {
  let depth = 0;
  for (const x of t) {
    if (x.start < el.start || x.name !== el.name) continue;
    if (x.start === el.start) { depth = 1; continue; }
    depth += x.close ? -1 : 1;
    if (depth === 0) return { from: el.start, to: x.end };
  }
  return null;
}
const within = (ext, x) => Boolean(ext && x && x.start > ext.from && x.start < ext.to);
// The text inside an element, tags and blanked comments and code left out.
const textOf = (t, el) => { const e = extent(t, el); return e ? t.html.slice(el.end, e.to).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() : ''; };
// Anything that would hide the element: this attribute set, on the element or on an ancestor.
const hides = (x) => 'hidden' in x.attrs || 'inert' in x.attrs || x.attrs['aria-hidden'] === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(x.attrs.style || '');
const byId = (t, id) => t.filter((x) => !x.close && x.attrs.id === id);
const scriptFrom = (t, re) => t.filter((x) => x.name === 'script' && !x.close && re.test(decode(x.attrs.src || '')));

// Everything that only exists when the analyzer is part of the build: the frame, the split, the screen, the landing page's anchor.
function leaks(t) {
  return t.some((x) => !x.close && (x.attrs.id === 'web-test' || x.attrs.id === 'tests' || 'data-ks-wave' in x.attrs || 'data-ks-track' in x.attrs
    || x.attrs.href === '#web-test' || classes(x).some((c) => c === 'ks-split__screen' || c === 'ks-split__tests' || c === 'ks-test')))
    || scriptFrom(t, /\/assets\/widgets\/signal-screen\.js(?:[?#]|$)/).length > 0;
}

const FRAME = 'kija-analyzer';
const analyzerSections = (t) => t.filter((x) => x.name === 'section' && !x.close && classes(x).includes('kb-analyzer'));
const fromAnalyzer = (x) => { try { return new URL(decode(x.attrs.src || '')).origin === analyzer.origin; } catch { return false; } };
const analyzerLoaders = (t) => scriptFrom(t, /\/embed\.js(?:[?#]|$)/);
const carriesFrame = (t) => byId(t, FRAME).length > 0 || analyzerSections(t).length > 0 || analyzerLoaders(t).some(fromAnalyzer);

// What every placement shares: one mount, one loader aimed at it, and a fallback link inside the mount. Returns the mount.
function checkFrame(where, t) {
  const loaders = analyzerLoaders(t);
  if (t.filter((x) => x.name === 'iframe').length) problems.push(`${where}: the frame must come from the loader, not the markup`);
  const mounts = byId(t, FRAME);
  if (mounts.length !== 1) { problems.push(`${where}: expected exactly one mount #${FRAME}, found ${mounts.length}`); return null; }
  const mount = mounts[0];
  if (loaders.length !== 1 || loaders[0].attrs['data-target'] !== FRAME) { problems.push(`${where}: expected exactly one embed loader, aimed at #${FRAME} (found ${loaders.length})`); return mount; }
  const ld = loaders[0];
  let u;
  try { u = new URL(decode(ld.attrs.src)); } catch { problems.push(`${where}: the loader src is not an absolute URL`); return mount; }
  if (u.origin !== analyzer.origin || u.pathname !== '/embed.js') problems.push(`${where}: the loader must be ${analyzer.origin}/embed.js (found ${u.href})`);
  // Async, not deferred: deferred scripts run in document order and this one sits ahead of the site's own, so a slow analyzer host
  // would hold back the whole site runtime and the brand quiz (src/templates/analyzer.js).
  if (!('async' in ld.attrs)) problems.push(`${where}: the loader script must be async, so a slow analyzer host cannot hold back the site's own scripts`);
  if ('nomodule' in ld.attrs || (ld.attrs.type && !/^(text|application)\/javascript$/i.test(ld.attrs.type))) problems.push(`${where}: the loader must be a classic script (document.currentScript is null in a module)`);
  const ext = extent(t, mount);
  // The styles hide the fallback link once the mount is marked ready (.kb-analyzer__frame[data-kgi-ready]) and reserve the
  // frame's height (.kb-analyzer__slot): both hang on these class names.
  if (!classes(mount).includes('kb-analyzer__frame')) problems.push(`${where}: the mount #${FRAME} must carry the class kb-analyzer__frame, which the styles use to hide the fallback link once the frame is ready`);
  if (!t.some((x) => !x.close && classes(x).includes('kb-analyzer__slot') && within(extent(t, x), mount))) problems.push(`${where}: the mount #${FRAME} must sit inside .kb-analyzer__slot, which reserves the frame's height`);
  // The loader finds its mount when it runs, and an async script can run as soon as it arrives, before the rest of the page is
  // parsed: so the whole mount has to be in the document ahead of it, or the frame never appears (src/templates/analyzer.js).
  if (ext && !(ld.start >= ext.to)) problems.push(`${where}: the loader must come after the whole mount #${FRAME}, so the mount is already in the page when an async loader runs`);
  const hiders = t.filter((x) => !x.close && hides(x) && x.start <= mount.start && (extent(t, x)?.to ?? 0) >= (ext?.to ?? Infinity));
  if (hiders.length) problems.push(`${where}: the mount #${FRAME} must be visible: <${hiders[0].name}> around it is hidden`);
  const links = t.filter((x) => x.name === 'a' && !x.close && classes(x).includes('kb-analyzer__fallback'));
  if (links.length !== 1) problems.push(`${where}: expected one fallback link, found ${links.length}`);
  else {
    if (decode(links[0].attrs.href || '') !== `${analyzer.origin}/`) problems.push(`${where}: the fallback link must go to ${analyzer.origin}/ (found ${links[0].attrs.href || 'no href'})`);
    // the CSS hides the link only when the mount is marked ready, so the link has to sit inside the mount
    if (!within(ext, links[0])) problems.push(`${where}: the fallback link must sit inside #${FRAME}, where the ready marker can hide it`);
    // it is the only way in until the frame is there, so it has to say something and be visible
    if (!textOf(t, links[0])) problems.push(`${where}: the fallback link has no text`);
    if (hides(links[0])) problems.push(`${where}: the fallback link must not be hidden`);
  }
  return mount;
}

// The first element after the hero's closing </header>, with nothing in between.
function directlyAfterHero(t, el) {
  const hero = [...t].reverse().find((x) => x.name === 'header' && x.close && x.start < el.start);
  return Boolean(hero) && t.filter((x) => x.start >= hero.end && x.start < el.start).length === 0;
}

function checkHome(label, t) {
  const where = `${label} — analyzer section`;
  const sections = analyzerSections(t);
  if (sections.length !== 1) { problems.push(`${where}: expected exactly one section, found ${sections.length}`); return; }
  const sec = sections[0], ext = extent(t, sec);
  if (!directlyAfterHero(t, sec)) problems.push(`${where}: must be the element directly after the hero's closing </header>`);
  const mount = checkFrame(where, t);
  if (mount && !within(ext, mount)) problems.push(`${where}: the mount #${FRAME} must be inside the section`);
  const h2 = t.filter((x) => x.name === 'h2' && !x.close && x.attrs.id === 'kb-analyzer-h' && within(ext, x));
  if (h2.length !== 1 || sec.attrs['aria-labelledby'] !== 'kb-analyzer-h') problems.push(`${where}: the section must be labelled by its h2 (aria-labelledby="kb-analyzer-h" and one <h2 id="kb-analyzer-h">)`);
}

// The signal screen: src/widgets/signal-screen.js drives these hooks, and without JavaScript the markup is what a visitor gets,
// so it has to be a finished, clear signal: one figure with one wave path, the readout saying "clear" and four chips all lit.
function checkScreen(where, t, wave) {
  const figs = t.filter((x) => x.name === 'figure' && !x.close && classes(x).includes('kb-wave') && within(extent(t, x), wave));
  if (figs.length !== 1) { problems.push(`${where}: the signal screen's wave must sit in one figure.kb-wave`); return; }
  if (!classes(figs[0]).includes('ks-wave')) problems.push(`${where}: the signal screen's figure must carry ks-wave, which keeps its caption the same height whatever word it shows`);
  const fe = extent(t, figs[0]);
  if (wave.name !== 'path') problems.push(`${where}: the signal screen's wave (data-ks-wave) must be an SVG path`);
  const reads = t.filter((x) => !x.close && 'data-ks-wave-read' in x.attrs && within(fe, x));
  if (reads.length !== 1 || textOf(t, reads[0]) !== 'clear') problems.push(`${where}: the signal screen needs one readout (data-ks-wave-read) that says "clear" until the script runs`);
  const chips = t.filter((x) => !x.close && 'data-ks-gap' in x.attrs && within(fe, x));
  if (chips.length !== 4 || !chips.every((c) => classes(c).includes('is-on') && textOf(t, c))) problems.push(`${where}: the signal screen needs four labelled chips (data-ks-gap), all lit (is-on) until the script runs (found ${chips.length})`);
  if (t.filter((x) => !x.close && ('data-ks-gap' in x.attrs || 'data-ks-wave-read' in x.attrs) && !within(fe, x)).length) problems.push(`${where}: the signal screen's readout and chips must all be inside its figure`);
}

// The tests split horizontally: the website check on top, the brand test just below, and the signal screen beside both.
function checkSignal(label, t) {
  const where = `${label} — website check on the Signal Test page`;
  const secs = byId(t, 'tests').filter((x) => x.name === 'section' && classes(x).includes('ks-split'));
  if (secs.length !== 1) { problems.push(`${where}: expected exactly one tests section (section#tests.ks-split), found ${secs.length}`); return; }
  const ext = extent(t, secs[0]);
  if (!('data-ks-track' in secs[0].attrs)) problems.push(`${where}: the tests section must carry data-ks-track, which the signal screen follows while it is pinned`);
  const heroes = t.filter((x) => x.name === 'header' && x.close && x.start < secs[0].start);
  if (!heroes.length) problems.push(`${where}: the tests section must come after the hero`);
  const webs = byId(t, 'web-test'), brands = byId(t, 'signal-test');
  if (webs.length !== 1 || brands.length !== 1) { problems.push(`${where}: expected one #web-test row and one #signal-test row, found ${webs.length} and ${brands.length}`); return; }
  const web = webs[0], brand = brands[0], webExt = extent(t, web), brandExt = extent(t, brand);
  if (!within(ext, web) || !within(ext, brand)) problems.push(`${where}: both tests must be inside the tests section`);
  if (!(web.start < brand.start)) problems.push(`${where}: the website check must come before (above) the brand test`);
  if (webExt && brandExt && !(webExt.to <= brand.start)) problems.push(`${where}: the two tests must be separate rows, not nested`);
  for (const [row, id] of [[web, 'ks-web-h'], [brand, 'ks-brand-h']]) {
    const rext = extent(t, row);
    if (row.attrs.role !== 'group') problems.push(`${where}: #${row.attrs.id} must be role="group", which is what lets its heading name it`);
    const h2 = t.filter((x) => x.name === 'h2' && !x.close && x.attrs.id === id && within(rext, x));
    if (row.attrs['aria-labelledby'] !== id || h2.length !== 1) problems.push(`${where}: #${row.attrs.id} must be labelled by its own h2 (aria-labelledby="${id}" and one <h2 id="${id}">)`);
  }
  const mount = checkFrame(where, t);
  if (mount && !within(webExt, mount)) problems.push(`${where}: the analyzer's frame must be in the website-check row`);
  const widgets = t.filter((x) => !x.close && x.attrs['data-kija-widget'] === 'signal-test');
  if (widgets.length !== 1 || !within(brandExt, widgets[0])) problems.push(`${where}: the brand test (data-kija-widget="signal-test") must appear once, in the brand row (found ${widgets.length})`);
  const waves = t.filter((x) => !x.close && 'data-ks-wave' in x.attrs);
  if (waves.length !== 1 || !within(ext, waves[0]) || within(webExt, waves[0]) || within(brandExt, waves[0])) problems.push(`${where}: expected one signal screen in the tests section, beside the two rows and not inside either (found ${waves.length})`);
  else checkScreen(where, t, waves[0]);
  // Beside: the screen's cell and the tests column are siblings in one grid, so the screen can be pinned while both tests scroll past.
  const columns = t.filter((x) => !x.close && classes(x).includes('ks-split__tests')), cells = t.filter((x) => !x.close && classes(x).includes('ks-split__screen'));
  const colExt = columns.length === 1 ? extent(t, columns[0]) : null, cellExt = cells.length === 1 ? extent(t, cells[0]) : null;
  if (!colExt || !cellExt || !within(colExt, web) || !within(colExt, brand) || within(colExt, cells[0]) || !within(cellExt, waves[0]) || cellExt.from < colExt.to
    || t.filter((x) => !x.close && classes(x).includes('ks-split__grid') && x.start < columns[0].start && extent(t, x)?.to > cellExt.to).length !== 1) {
    problems.push(`${where}: the tests column (both rows) and the signal screen's cell must be siblings in one .ks-split__grid, the screen after the column`);
  }
  // The hero's two buttons land on the two tests.
  const hero = t.find((x) => x.name === 'header' && !x.close), heroExt = hero && extent(t, hero);
  for (const target of ['#signal-test', '#web-test']) {
    if (!t.some((x) => x.name === 'a' && !x.close && x.attrs.href === target && within(heroExt, x))) problems.push(`${where}: the hero must have a button to ${target}`);
  }
  for (const [name, re] of [['signal-screen.js', /\/assets\/widgets\/signal-screen\.js(?:[?#]|$)/], ['brand-signal-test.js', /\/assets\/widgets\/brand-signal-test\.js(?:[?#]|$)/]]) {
    if (scriptFrom(t, re).length !== 1) problems.push(`${where}: expected one ${name} script`);
  }
}

// Its own landing page: the frame is the first thing after the hero, and the page offers the brand test next.
function checkLanding(label, t) {
  const where = `${label} — website-check page`;
  const rows = byId(t, 'web-test');
  if (rows.length !== 1) { problems.push(`${where}: expected one #web-test section, found ${rows.length}`); return; }
  if (!directlyAfterHero(t, rows[0])) problems.push(`${where}: the frame's section must be the element directly after the hero's closing </header>`);
  const mount = checkFrame(where, t);
  if (mount && !within(extent(t, rows[0]), mount)) problems.push(`${where}: the mount #${FRAME} must be inside the #web-test section`);
  const waves = t.filter((x) => !x.close && 'data-ks-wave' in x.attrs), tracks = t.filter((x) => !x.close && 'data-ks-track' in x.attrs);
  if (waves.length !== 1) problems.push(`${where}: expected one signal screen`);
  else {
    checkScreen(where, t, waves[0]);
    if (tracks.length !== 1 || !within(extent(t, tracks[0]), waves[0])) problems.push(`${where}: the signal screen must sit inside the one element marked data-ks-track`);
  }
  if (scriptFrom(t, /\/assets\/widgets\/signal-screen\.js(?:[?#]|$)/).length !== 1) problems.push(`${where}: expected one signal-screen.js script`);
}

// What the environment asks for, worked out here and not read back from the build's own decision (site.analyzer), so a broken
// gate in src/data/site.js cannot make the build and this check agree on the wrong answer.
const wanted = Boolean(process.env.KIJA_ANALYZER_ORIGIN) || process.env.VERCEL_ENV === 'preview';
if (wanted !== analyzer.enabled) problems.push(`analyzer section: the environment asks for it to be ${wanted ? 'included' : 'left out'}, but the build ${analyzer.enabled ? 'included it' : 'left it out'}`);

// /the-kija-method and its two A/B variants, each as a page and as a GHL fragment.
const signalFiles = ['', 'b2', 'b3'].flatMap((v) => [
  [`/the-kija-method${v ? '/' + v : ''}`, join(dist, 'the-kija-method', v, 'index.html')],
  [`/ghl/the-kija-method${v ? '--' + v : ''}`, join(dist, 'ghl', `the-kija-method${v ? '--' + v : ''}.html`)]
]);
const placements = [
  { check: checkHome, files: [['/', join(dist, 'index.html')], ['/ghl/home', join(dist, 'ghl', 'home.html')]] },
  { check: checkSignal, files: signalFiles },
  { check: checkLanding, files: [['/website-check', join(dist, 'website-check', 'index.html')], ['/ghl/website-check', join(dist, 'ghl', 'website-check.html')]] }
];
const allowed = new Set(placements.flatMap((pl) => pl.files.map(([, f]) => f)));

for (const { check, files: pf } of placements) {
  for (const [label, file] of pf) {
    let html;
    try { html = await readFile(file, 'utf8'); } catch {
      // Built only when the analyzer is part of the build: the landing page is the one file that may legitimately be missing.
      if (check === checkLanding && !analyzer.enabled) continue;
      problems.push(`${label} — expected ${file} in the build, and it is missing`); continue;
    }
    const t = tags(html);
    if (!analyzer.enabled) {
      if (carriesFrame(t) || leaks(t)) problems.push(`${label} — this build leaves the analyzer out, but its markup is in the page`);
      if (check === checkLanding) problems.push(`${label} — this build leaves the analyzer out, so the website-check page must not be built`);
      continue;
    }
    check(label, t);
  }
}

// The landing page is for campaign links: noindex, and out of the sitemap, unless that is changed on purpose in src/pages/website-check.js.
if (analyzer.enabled) {
  const landing = await readFile(join(dist, 'website-check', 'index.html'), 'utf8').catch(() => '');
  if (!tags(landing).some((x) => x.name === 'meta' && x.attrs.name === 'robots' && /noindex/i.test(x.attrs.content || ''))) problems.push('/website-check — the landing page must be noindex (it is for campaign links); if that is no longer wanted, change src/pages/website-check.js and this check (the noindex and sitemap rules here) together');
  if (/\/website-check(?![\w-])/.test(await readFile(join(dist, 'sitemap.xml'), 'utf8'))) problems.push('/website-check — the landing page must not be in the sitemap while it is noindex (this rule and the noindex rule above change together)');
}

// Nowhere else: not on another page, and not in another GHL fragment, whatever the build was asked for.
async function htmlFiles(d, out = []) {
  for (const e of await readdir(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) await htmlFiles(p, out);
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}
for (const file of await htmlFiles(dist)) {
  if (allowed.has(file)) continue;
  // Only a loader from the analyzer's own origin counts: another site's script that happens to be called embed.js does not.
  const t = tags(await readFile(file, 'utf8'));
  if (!analyzer.enabled && leaks(t)) problems.push(`${file.replace(/^dist/, '')} — this build leaves the analyzer out, but its markup is in the page`);
  if (carriesFrame(t)) problems.push(`${file.replace(/^dist/, '')} — the analyzer's frame, section or loader is on a page other than the home page, the Signal Test page and the website-check page`);
}

console.log(`\n  checked ${files.length} pages`);
if (problems.length) {
  console.error('\n  problems:\n' + problems.map((p) => '   ✗ ' + p).join('\n') + '\n');
  process.exit(1);
}
console.log('  no problems found\n');
