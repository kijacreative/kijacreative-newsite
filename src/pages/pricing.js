import { esc } from '../templates/layout.js';
import { hero, head, cards, objections, ctaBand } from '../templates/blocks.js';
import { basics } from '../data/pricing.js';
import { graph, breadcrumb, orgRef, pageUrl } from '../templates/schema.js';

/* ---------- /pricing — monthly website, CMS and SEO packages; custom quotes for the rest ----------------------------------- */
const faq = [
  { q: 'How much does a website with monthly SEO cost?', a: `Kija Creative packages are ${basics.slice(0, -1).map((b) => b.price).join(', ')} and ${basics.at(-1).price} a month. Each one includes a website with a content management system (CMS) and a manual SEO audit with edits. Custom work is quoted after a call.` },
  { q: 'What is the difference between the packages?', a: `The main difference is how often we do the SEO work: every month at ${basics[0].price}, every two weeks at ${basics[1].price} and every week at ${basics[2].price}. The website, the CMS and the marketing also step up with each package.` },
  { q: 'What is a manual SEO audit?', a: 'A person goes through your site, finds what is holding it back in search, and makes the edits.' },
  { q: 'What is a CMS?', a: 'A content management system lets you update your own website, such as the words and photos, without writing code. Each package comes with a different level of CMS, and we go through what you need on a call.' },
  { q: 'Which industries are these packages for?', a: 'Any industry. The package sets the schedule and the pieces, and we fit the site and the SEO work to your business.' },
  { q: 'Is ad spend included?', a: 'No. The monthly price covers our work on your ads, and you pay for the ad spend separately.' },
  { q: 'What if my needs do not fit a package?', a: 'Then we quote it as a custom project. Most of our work is scoped case by case.' }
];

export function pricingPage() {
  const body = `
${hero({
    eyebrow: 'Pricing · For any industry',
    title: 'A website that<br>keeps improving',
    lede: `<b>Packages are ${esc(basics[0].price)}, ${esc(basics[1].price)} and ${esc(basics[2].price)} a month.</b> Each one includes a website with a content management system (CMS) built in, and SEO work done by hand every month, every two weeks or every week.`,
    ctas: [
      { label: 'Book a call', href: '/book', track: 'cta_pricing_hero_book' }
    ]
  })}

<section class="k-section">
  <div class="k-wrap">
    ${head({ title: 'Monthly packages', sub: 'The more you invest, the more often we audit and edit your site for search.' })}
    <div class="k-grid k-g3">
      ${basics.map((b) => `
      <div class="k-card k-card--accent">
        <h3 class="k-h3-lg">${esc(b.price)} a month</h3>
        <p style="margin-top:12px"><b>${esc(b.includes[0])}</b></p>
        <ul class="k-list" style="margin-top:14px">${b.includes.slice(1).map((i) => `<li>${esc(i)}</li>`).join('')}</ul>
      </div>`).join('')}
    </div>
    <p style="margin-top:26px"><b>Ad spend is separate.</b> The monthly price covers our work. You pay for the ads themselves on top of it.</p>
  </div>
</section>

<section class="k-section k-section--line">
  <div class="k-wrap">
    ${head({ title: 'Custom work', sub: 'Most of what we do is built case by case. We learn what you need, agree on the scope, then quote it.' })}
    ${cards([
      { title: 'Brand', accent: 'accent', body: 'Strategy, identity and guidelines. <a class="k-link" href="/services/brand-development">See brand development</a>' },
      { title: 'Website', accent: 'accent', body: 'Larger or more interactive sites. <a class="k-link" href="/services/website-design">See website design</a>' },
      { title: 'Marketing CRM', accent: 'accent', body: 'Leads, pipeline and follow-up, set up around how you sell. <a class="k-link" href="/services/marketing-automation">See CRM and automation</a>' },
      { title: 'AI systems', accent: 'accent', body: 'Tools built around how your business works. <a class="k-link" href="/services/creative-ai-systems">See creative AI systems</a>' }
    ], 'k-g2')}
  </div>
</section>

${objections(faq, 'Pricing questions')}

${ctaBand({
    title: 'Not sure what<br>you need?',
    lede: 'Tell us what is going on. We will point you to a package or scope something for you.',
    primary: { label: 'Book a call', href: '/book', track: 'cta_pricing_band_book' },
    secondary: { label: 'Run the Fit Finder', href: '/fit-finder', track: 'cta_pricing_band_fitfinder' }
  })}`;

  return {
    path: '/pricing',
    title: 'Pricing',
    searchTitle: 'Website, CMS & Monthly SEO Packages | Kija Creative',
    description: `Website packages with a CMS and manual SEO built in, for any industry: ${basics.slice(0, -1).map((b) => b.price).join(', ')} and ${basics.at(-1).price} a month, with SEO edits monthly, every two weeks or weekly.`,
    body,
    schema: graph(
      {
        '@type': 'Service',
        '@id': `${pageUrl('/pricing')}#packages`,
        name: 'Website, CMS and SEO packages',
        serviceType: 'Website design, content management and SEO',
        url: pageUrl('/pricing'),
        provider: orgRef(),
        offers: basics.map((b) => {
          const price = b.price.replace(/[^0-9.]/g, '');
          return {
            '@type': 'Offer', name: `${b.seo} SEO package`, price, priceCurrency: 'USD', description: b.includes.join(', '),
            priceSpecification: { '@type': 'UnitPriceSpecification', price, priceCurrency: 'USD', unitCode: 'MON', unitText: 'month' }
          };
        })
      },
      {
        '@type': 'FAQPage',
        '@id': `${pageUrl('/pricing')}#faq`,
        mainEntity: faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } }))
      },
      breadcrumb([['Home', '/'], ['Pricing', '/pricing']])
    )
  };
}
