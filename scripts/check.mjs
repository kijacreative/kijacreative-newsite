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

/* The website analyzer sits directly below the hero on the home page (src/pages/home-b.js, site.analyzer), in the
   standalone page and in the GHL fragment (dist/ghl/home.html) alike. The section is opt-in (src/data/site.js): a build
   that was not given KIJA_ANALYZER_ORIGIN and is not a Vercel preview leaves it out, and then this check expects it to
   be absent everywhere. Run the check with the same environment as the build; a mismatch fails loudly.
   The markup is read with a small tag tokenizer (quoted attribute values, any case) rather than with patterns over raw
   text, so a word inside an attribute value or an upper-case tag name cannot fool it. */
function tags(html) {
  const out = [];
  // A commented-out section shows nothing, so it must not count as one (blanked, not removed, so offsets stay put).
  // This assumes well-formed comments, which is all the build emits (attribute values are escaped).
  html = html.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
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

const analyzerSections = (t) => t.filter((x) => x.name === 'section' && !x.close && classes(x).includes('kb-analyzer'));
const fromAnalyzer = (x) => { try { return new URL(decode(x.attrs.src || '')).origin === analyzer.origin; } catch { return false; } };
const analyzerLoaders = (t) => t.filter((x) => x.name === 'script' && !x.close && /\/embed\.js(?:[?#]|$)/.test(decode(x.attrs.src || '')));

function checkAnalyzer(label, html) {
  const where = `${label} — analyzer section`;
  const t = tags(html);
  const sections = analyzerSections(t);
  const loaders = analyzerLoaders(t);
  if (!analyzer.enabled) {
    if (sections.length || loaders.length) problems.push(`${where}: this build leaves the analyzer out, but its markup is in the page`);
    return;
  }
  if (sections.length !== 1) { problems.push(`${where}: expected exactly one section, found ${sections.length}`); return; }
  const sec = sections[0];
  const close = t.find((x) => x.name === 'section' && x.close && x.start > sec.start);
  const inside = t.filter((x) => x.start > sec.start && close && x.start < close.start);
  // directly after the hero: the first element tag after </header> is this section
  const hero = [...t].reverse().find((x) => x.name === 'header' && x.close && x.start < sec.start);
  const between = hero ? t.filter((x) => x.start >= hero.end && x.start < sec.start) : [];
  if (!hero || between.length) problems.push(`${where}: must be the element directly after the hero's closing </header>`);
  if (t.filter((x) => x.name === 'iframe').length) problems.push(`${where}: the frame must come from the loader, not the markup`);
  const mount = inside.filter((x) => x.attrs.id === 'kija-analyzer');
  if (mount.length !== 1) { problems.push(`${where}: expected exactly one mount #kija-analyzer inside the section, found ${mount.length}`); }
  const h2 = inside.filter((x) => x.name === 'h2' && !x.close && x.attrs.id === 'kb-analyzer-h');
  if (h2.length !== 1 || sec.attrs['aria-labelledby'] !== 'kb-analyzer-h') problems.push(`${where}: the section must be labelled by its h2 (aria-labelledby="kb-analyzer-h" and one <h2 id="kb-analyzer-h">)`);
  if (loaders.length !== 1 || loaders[0].attrs['data-target'] !== 'kija-analyzer') { problems.push(`${where}: expected exactly one embed loader, aimed at #kija-analyzer (found ${loaders.length})`); return; }
  const ld = loaders[0];
  let u;
  try { u = new URL(decode(ld.attrs.src)); } catch { problems.push(`${where}: the loader src is not an absolute URL`); return; }
  if (u.origin !== analyzer.origin || u.pathname !== "/embed.js") problems.push(`${where}: the loader must be ${analyzer.origin}/embed.js (found ${u.href})`);
  if (!('defer' in ld.attrs)) problems.push(`${where}: the loader script must be deferred`);
  if ('async' in ld.attrs) problems.push(`${where}: the loader script must not be async (it finds its mount through document.currentScript)`);
  if ('nomodule' in ld.attrs || (ld.attrs.type && !/^(text|application)\/javascript$/i.test(ld.attrs.type))) problems.push(`${where}: the loader must be a classic script (document.currentScript is null in a module)`);
  const links = inside.filter((x) => x.name === 'a' && !x.close && classes(x).includes('kb-analyzer__fallback'));
  if (links.length !== 1) problems.push(`${where}: expected one fallback link, found ${links.length}`);
  else {
    if (decode(links[0].attrs.href || '') !== `${analyzer.origin}/`) problems.push(`${where}: the fallback link must go to ${analyzer.origin}/ (found ${links[0].attrs.href || 'no href'})`);
    // the CSS hides the link only when the mount is marked ready, so the link has to sit inside the mount
    const m = mount[0];
    const mountClose = m && t.find((x) => x.name === 'div' && x.close && x.start > m.start);
    if (!m || !mountClose || links[0].start < m.end || links[0].start > mountClose.start) problems.push(`${where}: the fallback link must sit inside #kija-analyzer, where the ready marker can hide it`);
  }
}

// What the environment asks for, worked out here and not read back from the build's own decision (site.analyzer), so a broken
// gate in src/data/site.js cannot make the build and this check agree on the wrong answer.
const wanted = Boolean(process.env.KIJA_ANALYZER_ORIGIN) || process.env.VERCEL_ENV === 'preview';
if (wanted !== analyzer.enabled) problems.push(`analyzer section: the environment asks for it to be ${wanted ? 'included' : 'left out'}, but the build ${analyzer.enabled ? 'included it' : 'left it out'}`);

const homeFiles = [['/', join(dist, 'index.html')], ['/ghl/home', join(dist, 'ghl', 'home.html')]];
for (const [label, file] of homeFiles) checkAnalyzer(label, await readFile(file, 'utf8'));

// Nowhere else: not on another page, and not in another GHL fragment, whatever the build was asked for.
async function htmlFiles(d, out = []) {
  for (const e of await readdir(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) await htmlFiles(p, out);
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}
const homePaths = new Set(homeFiles.map(([, f]) => f));
for (const file of await htmlFiles(dist)) {
  if (homePaths.has(file)) continue;
  const t = tags(await readFile(file, 'utf8'));
  // Only a loader from the analyzer's own origin counts: another site's script that happens to be called embed.js does not.
  if (analyzerSections(t).length || analyzerLoaders(t).some(fromAnalyzer)) problems.push(`${file.replace(/^dist/, '')} — the analyzer's section or loader is on a page other than the home page`);
}

console.log(`\n  checked ${files.length} pages`);
if (problems.length) {
  console.error('\n  problems:\n' + problems.map((p) => '   ✗ ' + p).join('\n') + '\n');
  process.exit(1);
}
console.log('  no problems found\n');
