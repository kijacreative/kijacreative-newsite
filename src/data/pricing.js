/* Set monthly packages (/pricing), in US dollars. Source: the owner's package list and direction, December 2026.
   Every package is a website with a content management system (CMS) plus a manual SEO audit and edits; how often the SEO
   work happens is the main difference. What each CMS level covers and whether ad spend is included are not confirmed, so
   the page does not say. Everything else is bespoke and quoted after a call; the packages in offers.js keep their own
   price fields. The first item in `includes` is the SEO schedule, shown as the card's lead line. */
export const basics = [
  { price: '$500', seo: 'Monthly',
    includes: ['Manual SEO audit and edits every month', 'Basic website with a CMS built in', 'Basic ads'] },
  { price: '$1,000', seo: 'Every two weeks',
    includes: ['Manual SEO audit and edits every two weeks', 'Basic or custom website with a CMS built in', 'Ad strategy', 'Email campaigns'] },
  { price: '$1,500', seo: 'Weekly',
    includes: ['Manual SEO audit and edits every week', 'Website design with a CMS built in', 'Ad strategy', 'Lead generation and email campaigns'] }
];
