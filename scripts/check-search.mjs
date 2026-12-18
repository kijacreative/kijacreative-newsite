#!/usr/bin/env node
/* ==========================================================================
   SEARCH CHECKS — run by `npm run check` after the build and scripts/check.mjs.
   The generated output is the source of truth: everything here is read back
   from dist/, and the page count is whatever the build produced.

     1. One production origin. Every canonical, og:url, sitemap entry, robots
        Sitemap line and owned JSON-LD URL uses site.url (www), never the apex.
     2. Indexable pages: exactly one canonical equal to the clean production
        URL, a matching og:url, a unique title, a real description, one h1,
        and a sitemap entry. Noindex pages stay out of the sitemap.
     3. Every internal link points at a page the build emitted (or a redirect
        declared in vercel.json).
     4. JSON-LD parses, describes one business entity under one @id, and every
        provider/publisher/author points at it.
     5. Pricing: a null price can never surface as a starting number or $0.
        Both branches are exercised with in-memory fixtures; src/data is not
        changed.
   ========================================================================== */
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { site, pageUrl, ids } from '../src/data/site.js';
import { offers } from '../src/data/offers.js';
import { offerPage, pricingCopy } from '../src/pages/packages.js';

const dist = 'dist';
const problems = [];
const notes = [];
const fail = (where, msg) => problems.push(`${where} — ${msg}`);
const APEX = /https?:\/\/kijacreative\.com(?=[/"'?#\s]|$)/;

async function walk(d, out = []) {
  for (const e of await readdir(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'ghl' && e.name !== 'assets') await walk(p, out); }
    else if (e.name === 'index.html') out.push(p);
  }
  return out;
}
const pathOf = (f) => '/' + f.slice(dist.length + 1).replace(/(^|\/)index\.html$/, '').replace(/\/$/, '');
const attr = (tag, name) => (tag.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1];
const decode = (v) => String(v).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/* ---------- read the build ------------------------------------------------ */
const files = await walk(dist);
const pages = [];
for (const f of files) {
  const html = await readFile(f, 'utf8');
  const head = (html.match(/<head>([\s\S]*?)<\/head>/) || [])[1] || '';
  const path = pathOf(f) === '/' ? '/' : pathOf(f);
  pages.push({
    file: f, path, html, head,
    noindex: /<meta name="robots" content="[^"]*noindex/.test(head),
    canonicals: [...head.matchAll(/<link rel="canonical"[^>]*>/g)].map((m) => decode(attr(m[0], 'href'))),
    ogUrl: decode((head.match(/<meta property="og:url" content="([^"]*)"/) || [])[1] || ''),
    title: decode((head.match(/<title>([^<]*)<\/title>/) || [])[1] || '').trim(),
    description: decode((head.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '').trim(),
    h1s: (html.match(/<h1[\s>]/g) || []).length,
    ld: [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1])
  });
}
const byPath = new Map(pages.map((p) => [p.path, p]));
const indexable = pages.filter((p) => !p.noindex);

/* ---------- 1. sitemap + robots ------------------------------------------- */
const sitemap = await readFile(join(dist, 'sitemap.xml'), 'utf8');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const dupes = locs.filter((l, i) => locs.indexOf(l) !== i);
if (dupes.length) fail('/sitemap.xml', `duplicate entries: ${[...new Set(dupes)].join(', ')}`);
for (const loc of locs) {
  let u;
  try { u = new URL(loc); } catch { fail('/sitemap.xml', `not a URL: ${loc}`); continue; }
  if (u.origin !== site.url) fail('/sitemap.xml', `${loc} is not on ${site.url}`);
  if (u.search || u.hash) fail('/sitemap.xml', `${loc} carries a query or hash`);
  if (loc !== pageUrl(u.pathname)) fail('/sitemap.xml', `${loc} is not the clean URL ${pageUrl(u.pathname)}`);
  const p = byPath.get(u.pathname === '/' ? '/' : u.pathname.replace(/\/$/, ''));
  if (!p) fail('/sitemap.xml', `${loc} has no generated page`);
  else if (p.noindex) fail('/sitemap.xml', `${loc} is noindex but listed`);
}
for (const p of indexable) {
  if (p.path === '/404') continue;
  if (!locs.includes(pageUrl(p.path))) fail(p.path, 'indexable page missing from the sitemap');
}
const robots = await readFile(join(dist, 'robots.txt'), 'utf8');
if (!robots.includes(`Sitemap: ${pageUrl('/sitemap.xml')}`)) fail('/robots.txt', `Sitemap line must be ${pageUrl('/sitemap.xml')}`);
if (/^Disallow:\s*\/\s*$/m.test(robots)) fail('/robots.txt', 'disallows the whole site');
if (/User-agent:\s*(Googlebot|Bingbot|OAI-SearchBot|PerplexityBot)/i.test(robots)) notes.push('robots.txt names a specific crawler; check that is intended');
if (existsSync(join(dist, 'website-check', 'index.html')) && locs.includes(pageUrl('/website-check'))) fail('/sitemap.xml', '/website-check must stay out');

/* ---------- 2. per-page metadata ----------------------------------------- */
const titles = new Map();
for (const p of pages) {
  if (p.canonicals.length > 1 || (!p.noindex && p.canonicals.length !== 1)) fail(p.path, `expected one canonical, found ${p.canonicals.length}`);
  if (APEX.test(p.head)) fail(p.path, `head names the apex origin (use ${site.url})`);
  if (/\.vercel\.app/.test(p.head.replace(/<script[\s\S]*?<\/script>/g, ''))) fail(p.path, 'a preview host name is in the page metadata');
  if (p.noindex) continue;
  const want = pageUrl(p.path);
  if (p.canonicals[0] !== want) fail(p.path, `canonical ${p.canonicals[0]} should be ${want}`);
  if (p.ogUrl !== p.canonicals[0]) fail(p.path, `og:url ${p.ogUrl} does not match the canonical`);
  if (!p.title) fail(p.path, 'empty title');
  else if (titles.has(p.title)) fail(p.path, `title duplicates ${titles.get(p.title)}: "${p.title}"`);
  else titles.set(p.title, p.path);
  if (/Kija Creative.*Kija Creative/.test(p.title)) fail(p.path, `brand name twice in the title: "${p.title}"`);
  if (p.description.length < 50) fail(p.path, `description too thin (${p.description.length} chars)`);
  if (p.h1s !== 1) fail(p.path, `expected one h1, found ${p.h1s}`);
}

/* ---------- 3. internal link targets -------------------------------------- */
const vercel = JSON.parse(await readFile('vercel.json', 'utf8'));
const redirects = new Set((vercel.redirects || []).map((r) => r.source));
const known = (path) => byPath.has(path) || redirects.has(path) || path === '/404' || existsSync(join(dist, path.replace(/^\//, '')));
for (const p of pages) {
  for (const m of p.html.matchAll(/\shref="(\/[^"]*)"/g)) {
    const raw = decode(m[1]);
    if (raw.startsWith('//')) continue;
    const clean = raw.split('#')[0].split('?')[0].replace(/\/$/, '') || '/';
    if (clean.startsWith('/assets/') || clean.startsWith('/api/')) continue;
    if (!known(clean)) fail(p.path, `internal link to a missing page: ${raw}`);
  }
}

/* ---------- 4. structured data -------------------------------------------- */
const nodesOf = (json) => {
  const out = [];
  const visit = (n) => {
    if (Array.isArray(n)) return n.forEach(visit);
    if (!n || typeof n !== 'object') return;
    out.push(n);
    Object.values(n).forEach(visit);
  };
  visit(json);
  return out;
};
let orgDefinitions = 0;
for (const p of pages) {
  for (const raw of p.ld) {
    let json;
    try { json = JSON.parse(raw); } catch (e) { fail(p.path, `JSON-LD does not parse: ${e.message}`); continue; }
    if (APEX.test(raw)) fail(p.path, 'JSON-LD names the apex origin');
    for (const n of nodesOf(json)) {
      const type = [].concat(n['@type'] || []);
      if (n['@id'] === ids.organization && n.name) {
        orgDefinitions++;
        if (p.path !== '/') fail(p.path, 'the business entity is defined in full outside the homepage; reference it by @id');
        for (const k of ['name', 'url', 'address', 'telephone', 'email']) if (!n[k]) fail(p.path, `business entity lacks ${k}`);
        if (n.aggregateRating || n.review) fail(p.path, 'business entity carries ratings or reviews');
        if (n.url !== pageUrl('/')) fail(p.path, `business url should be ${pageUrl('/')}`);
      }
      for (const k of ['provider', 'publisher', 'author']) {
        if (n[k] && n[k]['@type'] === 'Organization' && n[k].name === site.name) fail(p.path, `${type[0]}.${k} restates Kija Creative instead of referencing ${ids.organization}`);
        if (n[k] && n[k]['@id'] && n[k]['@id'].startsWith(site.url + '/#') && n[k]['@id'] !== ids.organization && n[k]['@id'] !== ids.website) fail(p.path, `${type[0]}.${k} points at an unknown id ${n[k]['@id']}`);
      }
      for (const k of ['url', '@id', 'item', 'mainEntityOfPage']) {
        const v = n[k];
        if (typeof v !== 'string' || !/^https?:/.test(v)) continue;
        const u = new URL(v);
        if (/(^|\.)kijacreative\.com$/.test(u.hostname) && u.origin !== site.url) fail(p.path, `${k} ${v} is not on ${site.url}`);
        if (u.origin === site.url && !u.hash && !known(u.pathname.replace(/\/$/, '') || '/')) fail(p.path, `${k} ${v} has no page`);
      }
      if (type.includes('FAQPage')) {
        for (const q of [].concat(n.mainEntity || [])) {
          const text = q.acceptedAnswer?.text || '';
          if (text && !p.html.replace(/<[^>]+>/g, ' ').includes(text.slice(0, 60).replace(/&/g, '&amp;'))) fail(p.path, `FAQ answer not visible on the page: "${text.slice(0, 50)}…"`);
        }
      }
      if (type.includes('Offer') && (n.price === 0 || n.price === '0' || n.price == null)) fail(p.path, 'Offer without an approved price');
    }
  }
}
if (orgDefinitions !== 1) fail('/', `expected the business entity defined once, found ${orgDefinitions}`);

/* ---------- 5. pricing: both branches, from fixtures ---------------------- */
const fixtureNull = offers.filter((o) => o.type === 'productized').map((o) => ({ ...o, price: null }));
const copyNull = pricingCopy(fixtureNull);
if (/\$|starting/i.test(copyNull.title + copyNull.body)) fail('pricing fixture (null)', `promises a number: ${copyNull.title}`);
const copyPriced = pricingCopy(fixtureNull.map((o, i) => (i === 0 ? { ...o, price: '$4,500' } : o)));
if (!/starting-at/.test(copyPriced.body) || !/quoted after a call/.test(copyPriced.body)) fail('pricing fixture (mixed)', 'priced and unpriced tiers are not both described');
{
  const o = offers.find((x) => x.variants.length);
  const saved = o.price;
  try {
    o.price = null;
    const a = offerPage(o.slug, null).body;
    if (/Starting at|\$0\b/.test(a)) fail(`/${o.slug} fixture (null price)`, 'shows a starting price');
    if (!/Quoted after scope/.test(a)) fail(`/${o.slug} fixture (null price)`, 'lost the quote branch');
    o.price = '$4,500';
    const priced = offerPage(o.slug, null).body;
    if (!/Starting at/.test(priced) || !priced.includes('$4,500')) fail(`/${o.slug} fixture (price)`, 'does not show the starting price');
    if (/Starting at/.test(offerPage(o.slug, 'b').body)) fail(`/${o.slug}/b fixture (price)`, 'variant b must hide the price');
  } finally { o.price = saved; }
}
if (offers.every((o) => !o.price)) {
  for (const p of pages) {
    const text = p.html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');
    if (p.path.startsWith('/proofmail')) continue;   // ProofMail carries its own draft prices (CLAUDE.md)
    if (/starting (at|number|figure)[^.]{0,40}\$|\$0\b|starting-at figure, because/i.test(text)) fail(p.path, 'promises a starting price while every offer price is null');
  }
}

/* ---------- report -------------------------------------------------------- */
console.log(`\n  search checks: ${pages.length} pages, ${indexable.length} indexable, ${locs.length} in the sitemap, origin ${site.url}`);
const exceptions = pages.filter((p) => p.noindex).map((p) => p.path);
console.log(`  noindex by design (${exceptions.length}): ${exceptions.join(' ')}`);
notes.forEach((n) => console.log(`  note: ${n}`));
if (problems.length) {
  console.error(`\n  ${problems.length} problem${problems.length === 1 ? '' : 's'}:\n`);
  problems.forEach((p) => console.error('  ✗ ' + p));
  process.exit(1);
}
console.log('  no problems found\n');
