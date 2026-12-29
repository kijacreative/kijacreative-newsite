/* ==========================================================================
   STRUCTURED DATA — one business entity, referenced everywhere by @id.
   The homepage carries the full entity; every other page points at it with
   orgRef(), so search engines and answer engines see one Kija Creative, not
   one per page. Only facts the site already shows go in here: no ratings, no
   service areas beyond the published address, no hours.
   ========================================================================== */
import { site, pageUrl, ids, orgRef } from '../data/site.js';
import { hasMedia, mediaUrl } from '../data/media.js';

const abs = (mediaPath) => (hasMedia(mediaPath) ? site.url + mediaUrl(mediaPath) : null);

export function organization({ description } = {}) {
  const logo = abs(site.logo.icon);
  return {
    '@type': 'ProfessionalService',
    '@id': ids.organization,
    name: site.name,
    url: pageUrl('/'),
    ...(logo ? { logo, image: logo } : {}),
    description: description || site.description,
    email: site.email,
    telephone: site.phone,
    foundingDate: site.established,
    founder: founder(),
    slogan: 'Make your brand unmissable.',
    sameAs: [site.social.instagram, site.social.linkedin],
    address: {
      '@type': 'PostalAddress',
      streetAddress: site.address.street,
      addressLocality: site.address.city,
      addressRegion: site.address.region,
      postalCode: site.address.postal,
      addressCountry: 'US'
    }
  };
}

/* The founder, named on /about and in the homepage contact block. Name and role only until the owner supplies more. */
export const founder = () => ({
  '@type': 'Person',
  '@id': ids.founder,
  name: site.founder.name,
  jobTitle: site.founder.role,
  ...(abs(site.founder.photo) ? { image: abs(site.founder.photo) } : {}),
  url: pageUrl('/about'),
  worksFor: orgRef()
});

export const website = () => ({
  '@type': 'WebSite',
  '@id': ids.website,
  name: site.name,
  url: pageUrl('/'),
  publisher: orgRef()
});

/* items: [[name, path], ...] from the home page down to the current page. */
export const breadcrumb = (items) => ({
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: pageUrl(path) }))
});

/* Several nodes in one block, sharing one @context. */
export const graph = (...nodes) => ({ '@context': 'https://schema.org', '@graph': nodes.filter(Boolean) });

export { orgRef, pageUrl };
