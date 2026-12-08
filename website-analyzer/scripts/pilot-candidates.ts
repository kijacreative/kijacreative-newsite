/**
 * The peers considered for the pilot. Each home page was fetched and read by the engineer running the pilot, and
 * the page that was read is recorded with it. They are marked as chosen by the operator: no Kija analyst has
 * reviewed them yet, and the report does not say otherwise. A brand that could not be verified is not listed.
 * Only a brand an analyst has deliberately chosen as something to aspire to is marked aspirational. Nothing here
 * contacts any business.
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
      "Chosen by the operator as a reference for a larger independent brand in this market. It is not a like-for-like peer, and no check measures how strong its brand story or storefront is.",
    origin: "operator",
    sources: [
      { url: "https://senderopc.com/", title: "Sendero Provisions Co.: high quality goods inspired by the West", retrievedAt: RETRIEVED, kind: "home_page_read" },
    ],
  },
  {
    url: "https://thelittlewesternbrand.com/",
    label: "The Little Western Brand",
    exclude: "its customer is mainly a different audience from the subject's",
    origin: "operator",
    sources: [{ url: "https://thelittlewesternbrand.com/", title: "Baby and kids western wear", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
];

