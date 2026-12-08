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

/* The website analyzer sits directly below the hero on the home page (src/pages/home-b.js, site.analyzer).
   Guard the placement and the parts that keep the page whole when the frame does not load. A production build without
   KIJA_ANALYZER_ORIGIN leaves the section out on purpose (src/data/site.js); then the check expects it to be absent. */
{
  const home = await readFile(join(dist, 'index.html'), 'utf8');
  const where = '/ — analyzer section';
  const attr = (tag, name) => (tag.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1];
  const sec = (home.match(/<section\b[^>]*\bclass="kb-analyzer"[\s\S]*?<\/section>/) || [''])[0];
  const loaderTags = [...home.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]).filter((t) => /\bsrc="[^"]*\/embed\.js"/.test(t));
  if (!analyzer.enabled) {
    if (sec || loaderTags.length) problems.push(`${where}: this build leaves the analyzer out, but its markup is in the page`);
  } else {
    if (!/<\/header>\s*(?:<!--[\s\S]*?-->\s*)*<section\b[^>]*\bclass="kb-analyzer"/.test(home)) problems.push(`${where}: must be the element directly after the hero`);
    const mine = loaderTags.filter((t) => attr(t, 'data-target') === 'kija-analyzer');
    if (mine.length !== 1 || loaderTags.length !== 1) problems.push(`${where}: expected exactly one embed loader for #kija-analyzer, found ${mine.length} of ${loaderTags.length}`);
    else {
      const u = new URL(attr(mine[0], 'src'));
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))) problems.push(`${where}: loader must be https (${u.href})`);
      if (!/\sdefer(?=[\s>=])/.test(mine[0])) problems.push(`${where}: the loader script must be deferred`);
      const links = [...sec.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]).filter((t) => /\bclass="[^"]*\bkb-analyzer__fallback\b/.test(t));
      const fallback = links.length === 1 ? attr(links[0], 'href') : undefined;
      if (fallback !== `${u.origin}/`) problems.push(`${where}: expected one fallback link to the loader's origin (${u.origin}/), found ${links.length} (${fallback || 'no href'})`);
    }
    if (!/\bid="kija-analyzer"/.test(sec)) problems.push(`${where}: the mount element #kija-analyzer must be inside the section`);
    if (!/aria-labelledby="kb-analyzer-h"/.test(sec) || !/<h2[^>]*id="kb-analyzer-h"/.test(sec)) problems.push(`${where}: the section must be labelled by its h2`);
    if (/<iframe/.test(sec)) problems.push(`${where}: the frame must come from the loader, not the markup`);
  }
}

console.log(`\n  checked ${files.length} pages`);
if (problems.length) {
  console.error('\n  problems:\n' + problems.map((p) => '   ✗ ' + p).join('\n') + '\n');
  process.exit(1);
}
console.log('  no problems found\n');
