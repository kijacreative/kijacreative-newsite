/* Set monthly prices for basic needs (/pricing), in US dollars. Source: the owner's package list, December 2026.
   Everything else is bespoke and quoted after a call; the packages in offers.js keep their own price fields. */
export const basics = [
  { price: '$500', who: 'The essentials, kept up to date.',
    includes: ['Monthly SEO', 'Basic ads', 'Basic website'] },
  { price: '$1,000', who: 'More frequent work, plus email.',
    includes: ['SEO every two weeks', 'Ad strategy', 'Email campaigns', 'Basic or custom website'] },
  { price: '$1,500', who: 'Weekly work, plus lead generation.',
    includes: ['Weekly SEO', 'Ad strategy', 'Lead generation and email campaigns', 'Website design', 'Content management system (CMS)'] }
];
