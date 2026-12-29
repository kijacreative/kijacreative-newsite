/* Set monthly packages (/pricing), in US dollars. Source: the owner's package list and direction, December 2026.
   Every package is a website with a content management system (CMS) plus a manual SEO audit and edits; how often the SEO
   work happens is the main difference. Clients pay ad spend separately. What each CMS level covers is not
   confirmed, so the page only says the level differs. Everything else is bespoke and quoted after a call; the packages in offers.js keep their own
   price fields. "Custom", "Custom Advanced" and "Custom Advanced +" are the owner's level names; what the + adds is not confirmed.
   The first item in `includes` is the SEO schedule, shown as the card's lead line. */
export const basics = [
  { price: '$500', seo: 'Monthly',
    includes: ['Manual SEO audit and edits every month', 'Custom website with a CMS built in', 'Basic ads'] },
  { price: '$1,000', seo: 'Every two weeks',
    includes: ['Manual SEO audit and edits every two weeks', 'Custom Advanced website with a CMS built in', 'Ad strategy', 'Email campaigns'] },
  { price: '$1,500', seo: 'Weekly',
    includes: ['Manual SEO audit and edits every week', 'Custom Advanced + website with a CMS built in', 'Ad strategy', 'Lead generation and email campaigns'] }
];
