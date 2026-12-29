import { esc } from '../templates/layout.js';
import { hero, head, cards, objections, ctaBand } from '../templates/blocks.js';
import { basics } from '../data/pricing.js';
import { graph, breadcrumb, orgRef, pageUrl } from '../templates/schema.js';

/* ---------- /pricing — set prices for basic needs, custom quotes for the rest ----------------------------------- */
const faq = [
  { q: 'How much does Kija Creative charge?', a: `Basic packages are ${basics.slice(0, -1).map((b) => b.price).join(', ')} and ${basics.at(-1).price} a month. Custom work, such as a full brand, a larger website, a marketing CRM or an AI system, is quoted after a call.` },
  { q: 'Which package is right for my business?', a: `Choose ${basics[0].price} for the essentials, ${basics[1].price} to add email campaigns and an ad strategy, or ${basics[2].price} for weekly SEO and lead generation. If you are not sure, tell us what you need on a call.` },
  { q: 'What if my needs do not fit a package?', a: 'Then we quote it as a custom project. Most of our work is scoped case by case, and the packages are only there for businesses that need the basics.' }
];

export function pricingPage() {
  const body = `
${hero({
    eyebrow: 'Pricing · Marketing for small businesses',
    title: 'Clear prices<br>for the basics',
    lede: `<b>Basic marketing packages are ${esc(basics[0].price)}, ${esc(basics[1].price)} and ${esc(basics[2].price)} a month.</b> They cover SEO, ads and a website. Anything beyond the basics is scoped and quoted for your business.`,
    ctas: [
      { label: 'Book a call', href: '/book', track: 'cta_pricing_hero_book' }
    ]
  })}

<section class="k-section">
  <div class="k-wrap">
    ${head({ title: 'Basic packages', sub: 'For small businesses that need the essentials handled.' })}
    <div class="k-grid k-g3">
      ${basics.map((b) => `
      <div class="k-card k-card--accent">
        <h3 class="k-h3-lg">${esc(b.price)} a month</h3>
        <p class="k-dim" style="margin-top:12px">${esc(b.who)}</p>
        <ul class="k-list" style="margin-top:14px">${b.includes.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>
      </div>`).join('')}
    </div>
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
    lede: 'Tell us what is going on. We will point you to a basic package or scope something for you.',
    primary: { label: 'Book a call', href: '/book', track: 'cta_pricing_band_book' },
    secondary: { label: 'Run the Fit Finder', href: '/fit-finder', track: 'cta_pricing_band_fitfinder' }
  })}`;

  return {
    path: '/pricing',
    title: 'Pricing',
    searchTitle: 'Small Business Marketing Packages & Pricing | Kija Creative',
    description: `Small business marketing packages from a Dallas creative agency: ${basics.slice(0, -1).map((b) => b.price).join(', ')} and ${basics.at(-1).price} a month for SEO, ads and a website, plus custom quotes.`,
    body,
    schema: graph(
      {
        '@type': 'Service',
        '@id': `${pageUrl('/pricing')}#basic-packages`,
        name: 'Basic marketing packages',
        serviceType: 'Small business marketing',
        url: pageUrl('/pricing'),
        provider: orgRef(),
        offers: basics.map((b) => {
          const price = b.price.replace(/[^0-9.]/g, '');
          return {
            '@type': 'Offer', price, priceCurrency: 'USD', description: b.includes.join(', '),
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
