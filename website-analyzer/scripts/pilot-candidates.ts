/**
 * The peers considered for the Punchy Cowboy pilot. Each home page was fetched and read on 2026-12-07 by the
 * engineer running the pilot, and the page that was read is recorded with it. They are marked as chosen by the
 * operator: no Kija analyst has reviewed them yet, and the report does not say otherwise. A brand that could not
 * be verified is not listed.
 *
 * What these are, honestly: Punchy Cowboy's storefront is a hosted print-on-demand shop (Dashery), and its
 * sitemap lists no product pages, so its catalogue size is not known from the sitemap and no peer is called
 * larger or smaller than it on that basis. The candidates below are independent western apparel brands that
 * sell their own range on their own Shopify stores. They are the closest like-for-like set that could be
 * verified, not other hosted print-on-demand shops, and the report says so. Only a brand an analyst has
 * deliberately chosen as something to aspire to, with its size measured from its own sitemap, is marked
 * aspirational. Nothing here contacts any business.
 */
import type { CandidateInput } from "../src/engine/pipeline/competitive";

const RETRIEVED = "2026-12-07T00:00:00.000Z";

export const CANDIDATES: CandidateInput[] = [
  {
    url: "https://www.doublerwestern.com/",
    label: "Double R Western",
    origin: "operator",
    sources: [{ url: "https://www.doublerwestern.com/", title: "Double R Western: Western Graphic Tees, Hats & Hoodies. Independent heritage Western apparel", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
  {
    url: "https://steelsaddle.co/",
    label: "Steel & Saddle",
    origin: "operator",
    sources: [{ url: "https://steelsaddle.co/", title: "Steel & Saddle: country western tees, hoodies and caps, every design a verse, printed in Nashville", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
  {
    url: "https://cowboycool.com/",
    label: "Cowboy Cool",
    origin: "operator",
    sources: [{ url: "https://cowboycool.com/", title: "Cowboy Cool: a Texas-based western lifestyle brand, apparel, hats and accessories", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
  {
    url: "https://senderopc.com/",
    label: "Sendero Provisions Co.",
    requested: "aspirational",
    justification:
      "An independent Texas western brand that sells direct and through retailers. Its own sitemap lists about 1,800 product pages, far more than any other business considered, so it was chosen by the operator as a reference for a much larger independent brand in this market. It is not a like-for-like peer, and no check measures how strong its brand story or storefront is.",
    origin: "operator",
    sources: [
      { url: "https://senderopc.com/", title: "Sendero Provisions Co.: high quality goods inspired by the West", retrievedAt: RETRIEVED, kind: "home_page_read" },
    ],
  },
  {
    url: "https://thelittlewesternbrand.com/",
    label: "The Little Western Brand",
    exclude: "it is mostly baby and kids' western wear, so its customer is mainly a parent buying for a child rather than the adult western fan Punchy Cowboy serves",
    origin: "operator",
    sources: [{ url: "https://thelittlewesternbrand.com/", title: "Baby and kids western wear", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
];

