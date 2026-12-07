/**
 * The peers considered for the Punchy Cowboy pilot. Each home page was fetched and read by hand on
 * 2026-12-07 and the evidence is recorded with it. A brand that could not be verified is not listed.
 *
 * Scale: Punchy Cowboy is a small store (about 20 indexed pages). The engine treats a business roughly 8
 * times larger or more as not like-for-like unless an analyst marks it as an aspirational reference and
 * says why in writing, so that is what is done below. Nothing here contacts any business.
 */
import type { CandidateInput } from "../src/engine/pipeline/competitive";

const RETRIEVED = "2026-12-07T00:00:00.000Z";

export const CANDIDATES: CandidateInput[] = [
  {
    url: "https://www.doublerwestern.com/",
    label: "Double R Western",
    requested: "aspirational",
    justification:
      "Independent heritage Western apparel brand selling graphic tees, hats and hoodies nationally online. Its catalogue is far larger than Punchy Cowboy's, so it is not a like-for-like peer by size, but it is the closest match in what it sells and shows what a mature direct-to-consumer western store does.",
    origin: "analyst",
    sources: [{ url: "https://www.doublerwestern.com/", title: "Double R Western: Western Graphic Tees, Hats & Hoodies. Independent heritage Western apparel", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
  {
    url: "https://steelsaddle.co/",
    label: "Steel & Saddle",
    origin: "analyst",
    sources: [{ url: "https://steelsaddle.co/", title: "Steel & Saddle: country western tees, hoodies and caps, every design a verse, printed in Nashville", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
  {
    url: "https://cowboycool.com/",
    label: "Cowboy Cool",
    requested: "aspirational",
    justification:
      "Texas-based western lifestyle brand selling apparel, hats and accessories nationally. It is larger and sits at a higher price point than Punchy Cowboy, so it is a reference for range and brand presentation rather than a like-for-like peer.",
    origin: "analyst",
    sources: [{ url: "https://cowboycool.com/", title: "Cowboy Cool: a Texas-based western lifestyle brand, apparel, hats and accessories", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
  {
    url: "https://senderopc.com/",
    label: "Sendero Provisions Co.",
    requested: "aspirational",
    justification:
      "Independent Texas western brand known for funky art and one-of-a-kind graphic designs, sold direct and through retailers. It is larger and further along than Punchy Cowboy, so it shows what a strong brand story and storefront look like in this market.",
    origin: "analyst",
    sources: [
      { url: "https://senderopc.com/", title: "Sendero Provisions Co.: high quality goods inspired by the West", retrievedAt: RETRIEVED, kind: "home_page_read" },
      { url: "https://www.dallasmarketcenter.com/exhibitors/sendero-provisions-co/", title: "Dallas Market Center exhibitor listing", retrievedAt: RETRIEVED, kind: "web_search" },
    ],
  },
  {
    url: "https://thelittlewesternbrand.com/",
    label: "The Little Western Brand",
    exclude: "it sells baby and kids' western wear, so its customer is a parent buying for a child, not the adult western fan Punchy Cowboy serves",
    origin: "analyst",
    sources: [{ url: "https://thelittlewesternbrand.com/", title: "Baby and kids western wear", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
];

