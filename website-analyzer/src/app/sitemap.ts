import type { MetadataRoute } from "next";
import { BASE_URL } from "@/lib/site";

/** Only pages meant for the public. A scan result or a shared report is never listed here. */
export default function sitemap(): MetadataRoute.Sitemap {
  return ["/", "/methodology", "/bot", "/privacy"].map((path) => ({ url: `${BASE_URL}${path}` }));
}
