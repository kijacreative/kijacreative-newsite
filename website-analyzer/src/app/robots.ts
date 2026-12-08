import type { MetadataRoute } from "next";
import { BASE_URL } from "@/lib/site";

/**
 * The marketing pages may be indexed. Anything that belongs to one visitor or one business
 * (scan results, shared reports, the embed, the studio and the API) never is.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: ["/", "/methodology", "/bot", "/privacy"], disallow: ["/scan/", "/r/", "/c/", "/embed", "/studio", "/api/", "/analyze", "/report/", "/admin", "/login"] }],
    sitemap: `${BASE_URL}/sitemap.xml`,
  };
}
