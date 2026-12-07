import { describe, expect, it } from "vitest";
import { crawlDelayFor, isAllowed, parseRobots, robotsFacts, ROBOTS_MAX_BYTES, ROBOTS_PRODUCT_TOKEN } from "@/engine/net/robots";

const lines = (...l: string[]) => l.join("\n");
const allowed = (robots: string, path: string, agent?: string) => isAllowed(parseRobots(robots), path, agent);

// The example file from RFC 9309.
const RFC_EXAMPLE = lines(
  "# /robots.txt for http://www.example.com/",
  "",
  "User-Agent: *",
  "Disallow: *.gif$",
  "Disallow: /example/",
  "Allow: /publications/",
  "",
  "User-Agent: foobot",
  "Disallow:/",
  "Allow:/example/page.html",
  "Allow:/example/allowed.gif",
  "",
  "User-Agent: barbot",
  "User-Agent: bazbot",
  "Disallow: /example/page.html",
  "",
  "User-Agent: quxbot",
  "",
);

describe("RFC 9309 example file", () => {
  const robots = parseRobots(RFC_EXAMPLE);

  it("applies the * group to unknown crawlers", () => {
    expect(isAllowed(robots, "/", "otherbot")).toBe(true);
    expect(isAllowed(robots, "/index.html", "otherbot")).toBe(true);
    expect(isAllowed(robots, "/example/", "otherbot")).toBe(false);
    expect(isAllowed(robots, "/example/page.html", "otherbot")).toBe(false);
    expect(isAllowed(robots, "/publications/", "otherbot")).toBe(true);
    expect(isAllowed(robots, "/picture.gif", "otherbot")).toBe(false);
    expect(isAllowed(robots, "/picture.gif?x=1", "otherbot")).toBe(true);
  });

  it("gives foobot only its two allowed pages", () => {
    expect(isAllowed(robots, "/", "foobot")).toBe(false);
    expect(isAllowed(robots, "/anything", "foobot")).toBe(false);
    expect(isAllowed(robots, "/example/page.html", "foobot")).toBe(true);
    expect(isAllowed(robots, "/example/allowed.gif", "foobot")).toBe(true);
    expect(isAllowed(robots, "/example/other.html", "foobot")).toBe(false);
  });

  it("shares one group between barbot and bazbot and does not fall back to *", () => {
    for (const bot of ["barbot", "bazbot"]) {
      expect(isAllowed(robots, "/example/page.html", bot)).toBe(false);
      expect(isAllowed(robots, "/example/", bot)).toBe(true);
      expect(isAllowed(robots, "/picture.gif", bot)).toBe(true);
    }
  });

  it("treats an agent group with no rules as allow-all", () => {
    expect(isAllowed(robots, "/example/page.html", "quxbot")).toBe(true);
    expect(isAllowed(robots, "/picture.gif", "quxbot")).toBe(true);
  });

  it("matches agent names case-insensitively", () => {
    expect(isAllowed(robots, "/", "FOOBOT")).toBe(false);
    expect(isAllowed(robots, "/", "FooBot")).toBe(false);
  });
});

describe("rule precedence", () => {
  it("the longest match wins", () => {
    const r = lines("User-agent: *", "Disallow: /", "Allow: /public", "Disallow: /public/private");
    expect(allowed(r, "/other")).toBe(false);
    expect(allowed(r, "/public/page")).toBe(true);
    expect(allowed(r, "/public/private/x")).toBe(false);
  });

  it("Allow wins an exact length tie", () => {
    const r = lines("User-agent: *", "Disallow: /folder", "Allow: /folder");
    expect(allowed(r, "/folder/page")).toBe(true);
    const reversed = lines("User-agent: *", "Allow: /folder", "Disallow: /folder");
    expect(allowed(reversed, "/folder/page")).toBe(true);
  });

  it("Allow wins a tie between patterns of equal length even when one is a wildcard", () => {
    // "/a*" and "/ab" are both 3 octets long and both match /abc, so Allow wins.
    const r = lines("User-agent: *", "Disallow: /a*", "Allow: /ab");
    expect(allowed(r, "/abc")).toBe(true);
    // Only the wildcard rule matches /axc, so it is the longest (and only) match.
    expect(allowed(r, "/axc")).toBe(false);
  });

  it("a longer Disallow beats a shorter Allow", () => {
    const r = lines("User-agent: *", "Allow: /p", "Disallow: /page");
    expect(allowed(r, "/page")).toBe(false);
    expect(allowed(r, "/pizza")).toBe(true);
  });

  it("Allow: /p against Disallow: / allows /page", () => {
    expect(allowed(lines("User-agent: *", "Allow: /p", "Disallow: /"), "/page")).toBe(true);
  });

  it("Allow: /$ against Disallow: / allows only the home page", () => {
    const r = lines("User-agent: *", "Allow: /$", "Disallow: /");
    expect(allowed(r, "/")).toBe(true);
    expect(allowed(r, "/page.htm")).toBe(false);
  });

  it("a longer wildcard rule beats a shorter Allow and a longer Allow beats the wildcard", () => {
    expect(allowed(lines("User-agent: *", "Allow: /page", "Disallow: /*.htm"), "/page.htm")).toBe(false);
    expect(allowed(lines("User-agent: *", "Allow: /page.htm", "Disallow: /*.htm"), "/page.htm")).toBe(true);
  });

  it("no rules means allowed, and an empty Disallow means nothing is disallowed", () => {
    expect(allowed("", "/anything")).toBe(true);
    expect(allowed(lines("User-agent: *", "Disallow:"), "/anything")).toBe(true);
    expect(allowed(lines("User-agent: *", "Allow:", "Disallow: /x"), "/x")).toBe(false);
  });
});

describe("wildcards and end anchors", () => {
  it("* matches any run of characters, including none", () => {
    const r = lines("User-agent: *", "Disallow: /private*/secret");
    expect(allowed(r, "/private/secret")).toBe(false);
    expect(allowed(r, "/private123/secret/x")).toBe(false);
    expect(allowed(r, "/private/a/b/secret")).toBe(false);
    expect(allowed(r, "/public/secret")).toBe(true);
    expect(allowed(r, "/private/other")).toBe(true);
  });

  it("matches query strings with a leading wildcard", () => {
    const r = lines("User-agent: *", "Disallow: /*?");
    expect(allowed(r, "/a?b=1")).toBe(false);
    expect(allowed(r, "/a")).toBe(true);
    const session = lines("User-agent: *", "Disallow: /*?sessionid=");
    expect(allowed(session, "/a?x=1&sessionid=9")).toBe(true);
    expect(allowed(session, "/a?sessionid=9")).toBe(false);
  });

  it("$ anchors the end of the path", () => {
    const r = lines("User-agent: *", "Disallow: /*.pdf$");
    expect(allowed(r, "/a.pdf")).toBe(false);
    expect(allowed(r, "/dir/a.pdf")).toBe(false);
    expect(allowed(r, "/a.pdf?download=1")).toBe(true);
    expect(allowed(r, "/a.pdfx")).toBe(true);
    expect(allowed(r, "/a.PDF")).toBe(true);
  });

  it("a rule without wildcards is a prefix match", () => {
    const r = lines("User-agent: *", "Disallow: /fish");
    for (const p of ["/fish", "/fish.html", "/fish/salmon.html", "/fishheads", "/fishheads/yummy.html", "/fish.php?id=anything"]) expect(allowed(r, p)).toBe(false);
    for (const p of ["/Fish.asp", "/catfish", "/?id=fish", "/desert/fish"]) expect(allowed(r, p)).toBe(true);
  });

  it("a trailing slash only matches the folder", () => {
    const r = lines("User-agent: *", "Disallow: /fish/");
    expect(allowed(r, "/fish/")).toBe(false);
    expect(allowed(r, "/fish/salmon.htm")).toBe(false);
    expect(allowed(r, "/fish")).toBe(true);
    expect(allowed(r, "/fish.html")).toBe(true);
  });

  it("a $ that is not at the end is an ordinary character", () => {
    const r = lines("User-agent: *", "Disallow: /a$b");
    expect(allowed(r, "/a$b")).toBe(false);
    expect(allowed(r, "/ab")).toBe(true);
  });

  it("handles many wildcards and backtracking correctly", () => {
    const r = lines("User-agent: *", "Disallow: /*a*b*c$");
    expect(allowed(r, "/xaxbxc")).toBe(false);
    expect(allowed(r, "/abc")).toBe(false);
    expect(allowed(r, "/cba")).toBe(true);
    expect(allowed(r, "/xaxbxcx")).toBe(true);
  });

  it("is case sensitive for paths", () => {
    const r = lines("User-agent: *", "Disallow: /Admin");
    expect(allowed(r, "/Admin")).toBe(false);
    expect(allowed(r, "/admin")).toBe(true);
  });

  it("normalises percent-encoding on both sides", () => {
    expect(allowed(lines("User-agent: *", "Disallow: /caf%C3%A9"), "/caf%c3%a9")).toBe(false);
    expect(allowed(lines("User-agent: *", "Disallow: /café"), "/caf%C3%A9")).toBe(false);
    expect(allowed(lines("User-agent: *", "Disallow: /caf%C3%A9"), "https://example.com/café")).toBe(false);
    expect(allowed(lines("User-agent: *", "Disallow: /~user"), "/%7Euser")).toBe(false);
    expect(allowed(lines("User-agent: *", "Disallow: /foo%2Fbar"), "/foo/bar")).toBe(true);
  });

  it("ignores rules that do not start with a slash or a wildcard", () => {
    expect(allowed(lines("User-agent: *", "Disallow: admin"), "/admin")).toBe(true);
  });

  it("accepts absolute URLs and paths without a leading slash", () => {
    const r = lines("User-agent: *", "Disallow: /private");
    expect(allowed(r, "https://example.com/private/x?y=1")).toBe(false);
    expect(allowed(r, "https://example.com/open")).toBe(true);
    expect(allowed(r, "private")).toBe(false);
  });
});

describe("group selection", () => {
  it("prefers our own group over *", () => {
    const r = lines("User-agent: *", "Disallow: /", "", `User-agent: ${ROBOTS_PRODUCT_TOKEN}`, "Disallow: /private");
    expect(allowed(r, "/")).toBe(true);
    expect(allowed(r, "/private/x")).toBe(false);
    expect(allowed(r, "/", "somebot")).toBe(false);
  });

  it("matches case-insensitively and ignores a version suffix on the group name", () => {
    expect(allowed(lines("user-agent: kijagrowthintelligencebot", "disallow: /x"), "/x")).toBe(false);
    expect(allowed(lines("User-agent: KIJAGROWTHINTELLIGENCEBOT", "Disallow: /x"), "/x")).toBe(false);
    expect(allowed(lines("User-agent: KijaGrowthIntelligenceBot/1.0", "Disallow: /x"), "/x")).toBe(false);
  });

  it("accepts a full User-Agent string and reduces it to the product token", () => {
    const r = lines("User-agent: KijaGrowthIntelligenceBot", "Disallow: /x");
    expect(allowed(r, "/x", "KijaGrowthIntelligenceBot/1.0 (+https://analyze.kijacreative.com/bot)")).toBe(false);
  });

  it("does not match on a prefix or substring of the agent name", () => {
    const r = lines("User-agent: Kija", "Disallow: /", "", "User-agent: *", "Allow: /");
    expect(allowed(r, "/")).toBe(true);
    const r2 = lines("User-agent: KijaGrowthIntelligenceBotExtra", "Disallow: /");
    expect(allowed(r2, "/")).toBe(true);
  });

  it("merges separate groups that name the same agent", () => {
    const r = lines("User-agent: kijagrowthintelligencebot", "Disallow: /a", "", "User-agent: other", "Disallow: /z", "", "User-agent: KijaGrowthIntelligenceBot", "Disallow: /b");
    expect(allowed(r, "/a")).toBe(false);
    expect(allowed(r, "/b")).toBe(false);
    expect(allowed(r, "/z")).toBe(true);
  });

  it("merges separate * groups", () => {
    const r = lines("User-agent: *", "Disallow: /a", "", "User-agent: x", "Disallow: /", "", "User-agent: *", "Disallow: /b");
    expect(allowed(r, "/a", "unknown")).toBe(false);
    expect(allowed(r, "/b", "unknown")).toBe(false);
    expect(allowed(r, "/c", "unknown")).toBe(true);
  });

  it("allows everything when nothing matches and there is no * group", () => {
    expect(allowed(lines("User-agent: otherbot", "Disallow: /"), "/")).toBe(true);
  });

  it("applies several user-agent lines to one group", () => {
    const r = lines("User-agent: a", "User-agent: b", "User-agent: c", "Disallow: /x");
    for (const bot of ["a", "b", "c"]) expect(allowed(r, "/x", bot)).toBe(false);
    expect(allowed(r, "/x", "d")).toBe(true);
  });

  it("starts a new group when a user-agent line follows a rule", () => {
    const r = lines("User-agent: a", "Disallow: /x", "User-agent: b", "Disallow: /y");
    expect(allowed(r, "/x", "a")).toBe(false);
    expect(allowed(r, "/y", "a")).toBe(true);
    expect(allowed(r, "/y", "b")).toBe(false);
    expect(allowed(r, "/x", "b")).toBe(true);
  });

  it("ignores rules that appear before any user-agent line", () => {
    expect(allowed(lines("Disallow: /", "User-agent: *", "Allow: /"), "/x")).toBe(true);
  });

  it("evaluates only the * group when asked for *", () => {
    const r = lines(`User-agent: ${ROBOTS_PRODUCT_TOKEN}`, "Disallow: /", "", "User-agent: *", "Allow: /");
    expect(allowed(r, "/", "*")).toBe(true);
    expect(allowed(r, "/")).toBe(false);
  });
});

describe("file syntax tolerance", () => {
  it("handles CRLF, CR and LF line endings", () => {
    for (const eol of ["\r\n", "\r", "\n"]) {
      const r = `User-agent: *${eol}Disallow: /a${eol}Disallow: /b${eol}`;
      expect(allowed(r, "/a")).toBe(false);
      expect(allowed(r, "/b")).toBe(false);
      expect(allowed(r, "/c")).toBe(true);
    }
  });

  it("strips a UTF-8 byte order mark, as a string and as bytes", () => {
    const text = "User-agent: *\r\nDisallow: /secret\r\n";
    expect(allowed(`﻿${text}`, "/secret")).toBe(false);
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]);
    expect(isAllowed(parseRobots(bytes), "/secret")).toBe(false);
  });

  it("ignores comments and blank lines", () => {
    const r = lines("# a comment", "", "User-agent: * # everyone", "Disallow: /a # not b", "   # indented comment", "Disallow: /b#c");
    expect(allowed(r, "/a")).toBe(false);
    expect(allowed(r, "/b")).toBe(false);
    expect(allowed(r, "/c")).toBe(true);
  });

  it("tolerates odd spacing and key case", () => {
    const r = lines("USER-AGENT :   *  ", "DISALLOW:/a", "  disallow  :  /b  ", "ALLOW: /a/ok");
    expect(allowed(r, "/a")).toBe(false);
    expect(allowed(r, "/b")).toBe(false);
    expect(allowed(r, "/a/ok")).toBe(true);
  });

  it("skips lines without a colon, unknown keys and binary junk", () => {
    const r = lines("User-agent: *", "this is not a directive", "Noindex: /x", "\u0000\u0001\u0002", "Disallow: /real");
    expect(allowed(r, "/real")).toBe(false);
    expect(allowed(r, "/x")).toBe(true);
  });

  it("parses an HTML page as a file with no rules", () => {
    const parsed = parseRobots("<!doctype html><html><head><title>Not found</title></head><body>Page missing: use the menu</body></html>");
    expect(parsed.groups).toEqual([]);
  });

  it("does not crash on an empty file or a lone BOM", () => {
    expect(parseRobots("").groups).toEqual([]);
    expect(parseRobots("﻿").groups).toEqual([]);
    expect(parseRobots(new Uint8Array()).bytes).toBe(0);
  });
});

describe("size limits", () => {
  /** Exactly `bytes` bytes of comment, ending with a newline. */
  const filler = (bytes: number) => (bytes < 2 ? "" : `#${"x".repeat(bytes - 2)}\n`);

  it("ignores everything after the first 500 KiB", () => {
    const head = "User-agent: *\nDisallow: /early\n";
    const body = `${head}${filler(ROBOTS_MAX_BYTES - head.length)}Disallow: /late\n`;
    expect(Buffer.byteLength(body)).toBeGreaterThan(ROBOTS_MAX_BYTES);
    const parsed = parseRobots(body);
    expect(parsed.truncated).toBe(true);
    expect(parsed.bytes).toBe(Buffer.byteLength(body));
    expect(isAllowed(parsed, "/early")).toBe(false);
    expect(isAllowed(parsed, "/late")).toBe(true);
  });

  it("keeps rules that end before the limit", () => {
    const head = "User-agent: *\nDisallow: /kept\n";
    const body = `${head}${filler(ROBOTS_MAX_BYTES - head.length - 100)}Disallow: /also-kept\n${filler(1000)}Disallow: /dropped\n`;
    const parsed = parseRobots(body);
    expect(isAllowed(parsed, "/kept")).toBe(false);
    expect(isAllowed(parsed, "/also-kept")).toBe(false);
    expect(isAllowed(parsed, "/dropped")).toBe(true);
  });

  it("drops an incomplete last line instead of treating a prefix as a rule", () => {
    const head = "User-agent: *\n";
    const pad = filler(ROBOTS_MAX_BYTES - head.length - 12);
    const body = `${head}${pad}Disallow: /secret-area\n`;
    expect(Buffer.byteLength(body)).toBeGreaterThan(ROBOTS_MAX_BYTES);
    const parsed = parseRobots(body);
    expect(parsed.truncated).toBe(true);
    // The cut lands inside "Disallow: /secret-area". A kept prefix such as "/sec" would block far more.
    expect(isAllowed(parsed, "/secret-area")).toBe(true);
    expect(isAllowed(parsed, "/sec")).toBe(true);
    expect(isAllowed(parsed, "/")).toBe(true);
  });

  it("honours a custom limit and byte input", () => {
    const bytes = Buffer.from("User-agent: *\nDisallow: /a\nDisallow: /b\n");
    const parsed = parseRobots(bytes, { maxBytes: 26 });
    expect(parsed.truncated).toBe(true);
    expect(isAllowed(parsed, "/a")).toBe(false);
    expect(isAllowed(parsed, "/b")).toBe(true);
  });

  it("survives hostile wildcard rules without stalling, and fails closed", () => {
    const rule = `Disallow: /${"*a".repeat(12)}*b\n`;
    const body = `User-agent: *\n${rule.repeat(4000)}`;
    const parsed = parseRobots(body);
    const started = performance.now();
    const result = isAllowed(parsed, `/${"a".repeat(2000)}`);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(result).toBe(false);
  });

  it("ignores absurdly long patterns", () => {
    const parsed = parseRobots(`User-agent: *\nDisallow: /${"a".repeat(5000)}\nDisallow: /ok\n`);
    expect(isAllowed(parsed, `/${"a".repeat(5000)}`)).toBe(true);
    expect(isAllowed(parsed, "/ok")).toBe(false);
  });
});

describe("crawl delay and sitemaps", () => {
  it("reads Crawl-delay for our group and falls back to *", () => {
    expect(crawlDelayFor(parseRobots(lines("User-agent: *", "Crawl-delay: 5")))).toBe(5);
    expect(crawlDelayFor(parseRobots(lines(`User-agent: ${ROBOTS_PRODUCT_TOKEN}`, "Crawl-delay: 2.5", "", "User-agent: *", "Crawl-delay: 30")))).toBe(2.5);
    expect(crawlDelayFor(parseRobots(lines("User-agent: other", "Crawl-delay: 9")))).toBeUndefined();
  });

  it("ignores invalid Crawl-delay values", () => {
    for (const bad of ["abc", "-3", "", "5s", "1e3", "NaN"]) {
      expect(crawlDelayFor(parseRobots(lines("User-agent: *", `Crawl-delay: ${bad}`)))).toBeUndefined();
    }
  });

  it("does not let Crawl-delay end the user-agent run", () => {
    const parsed = parseRobots(lines("User-agent: a", "Crawl-delay: 3", "User-agent: b", "Disallow: /x"));
    expect(crawlDelayFor(parsed, "a")).toBe(3);
    expect(isAllowed(parsed, "/x", "b")).toBe(false);
    expect(isAllowed(parsed, "/x", "a")).toBe(true);
  });

  it("collects absolute http and https sitemap URLs from anywhere, de-duplicated", () => {
    const parsed = parseRobots(
      lines(
        "Sitemap: https://example.com/sitemap.xml",
        "User-agent: *",
        "Disallow: /x",
        "Sitemap: https://example.com/news.xml",
        "sitemap: https://example.com/sitemap.xml",
        "Sitemap: /relative.xml",
        "Sitemap: ftp://example.com/s.xml",
        "Sitemap: javascript:alert(1)",
        "Sitemap:",
      ),
    );
    expect(parsed.sitemaps).toEqual(["https://example.com/sitemap.xml", "https://example.com/news.xml"]);
  });

  it("does not let a Sitemap line split a group", () => {
    const parsed = parseRobots(lines("User-agent: a", "Sitemap: https://example.com/s.xml", "User-agent: b", "Disallow: /x"));
    expect(isAllowed(parsed, "/x", "a")).toBe(false);
    expect(isAllowed(parsed, "/x", "b")).toBe(false);
  });
});

describe("robotsFacts and AI crawler rules", () => {
  const URL_ = "https://example.com/robots.txt";

  it("extracts AI crawler rules, sitemaps, delay and size", () => {
    const body = lines(
      "User-agent: GPTBot",
      "Disallow: /",
      "",
      "User-agent: CCBot",
      "Disallow: /",
      "",
      "User-agent: *",
      "Allow: /",
      "Crawl-delay: 4",
      "Sitemap: https://example.com/sitemap.xml",
    );
    const facts = robotsFacts({ url: URL_, status: 200, body });
    expect(facts).toEqual({
      url: URL_,
      status: 200,
      present: true,
      allowsAllCrawlersOnHome: false,
      blocksOurBot: false,
      disallowedAllForStar: false,
      sitemapUrls: ["https://example.com/sitemap.xml"],
      crawlDelaySeconds: 4,
      aiCrawlerRules: [
        { agent: "GPTBot", blocked: true },
        { agent: "Google-Extended", blocked: false },
        { agent: "PerplexityBot", blocked: false },
        { agent: "ClaudeBot", blocked: false },
        { agent: "CCBot", blocked: true },
      ],
      rawBytes: Buffer.byteLength(body),
    });
  });

  it("recognises every named AI crawler case-insensitively", () => {
    const body = ["gptbot", "GOOGLE-EXTENDED", "PerplexityBot", "claudebot", "CCBot"].map((a) => `User-agent: ${a}\nDisallow: /`).join("\n\n");
    const facts = robotsFacts({ url: URL_, status: 200, body });
    expect(facts.aiCrawlerRules.map((r) => r.blocked)).toEqual([true, true, true, true, true]);
    expect(facts.blocksOurBot).toBe(false);
    expect(facts.allowsAllCrawlersOnHome).toBe(false);
  });

  it("reports a site-wide block for * and inherits it for every AI crawler and for us", () => {
    const facts = robotsFacts({ url: URL_, status: 200, body: "User-agent: *\nDisallow: /\n" });
    expect(facts.disallowedAllForStar).toBe(true);
    expect(facts.blocksOurBot).toBe(true);
    expect(facts.allowsAllCrawlersOnHome).toBe(false);
    expect(facts.aiCrawlerRules.every((r) => r.blocked)).toBe(true);
  });

  it("an explicit allow for a crawler overrides the * block", () => {
    const facts = robotsFacts({ url: URL_, status: 200, body: "User-agent: *\nDisallow: /\n\nUser-agent: ClaudeBot\nAllow: /\n" });
    expect(facts.aiCrawlerRules.find((r) => r.agent === "ClaudeBot")?.blocked).toBe(false);
    expect(facts.aiCrawlerRules.find((r) => r.agent === "GPTBot")?.blocked).toBe(true);
  });

  it("blocksOurBot is about the home page, not any subpath", () => {
    const facts = robotsFacts({ url: URL_, status: 200, body: "User-agent: *\nDisallow: /admin\n" });
    expect(facts.blocksOurBot).toBe(false);
    expect(facts.disallowedAllForStar).toBe(false);
    expect(facts.allowsAllCrawlersOnHome).toBe(true);
  });

  it("a block aimed at our bot only is reported as blocksOurBot", () => {
    const facts = robotsFacts({ url: URL_, status: 200, body: `User-agent: ${ROBOTS_PRODUCT_TOKEN}\nDisallow: /\n` });
    expect(facts.blocksOurBot).toBe(true);
    expect(facts.disallowedAllForStar).toBe(false);
    expect(facts.allowsAllCrawlersOnHome).toBe(false);
  });

  it("treats a 404 as an absent file that allows everything", () => {
    const facts = robotsFacts({ url: URL_, status: 404, body: "Not found" });
    expect(facts).toMatchObject({ present: false, allowsAllCrawlersOnHome: true, blocksOurBot: false, disallowedAllForStar: false, sitemapUrls: [], rawBytes: 0, status: 404 });
    expect(facts.crawlDelaySeconds).toBeUndefined();
    expect(facts.aiCrawlerRules.every((r) => !r.blocked)).toBe(true);
  });

  it("does not read rules out of an error body", () => {
    const facts = robotsFacts({ url: URL_, status: 503, body: "User-agent: *\nDisallow: /\n" });
    expect(facts).toMatchObject({ present: false, disallowedAllForStar: false, rawBytes: 0 });
  });

  it("treats an HTML page served at /robots.txt as not present", () => {
    const facts = robotsFacts({ url: URL_, status: 200, body: "<!DOCTYPE html><html><body>Hello</body></html>" });
    expect(facts.present).toBe(false);
    expect(facts.rawBytes).toBe(0);
  });

  it("treats an empty 200 as a present file that allows everything", () => {
    const facts = robotsFacts({ url: URL_, status: 200, body: "" });
    expect(facts).toMatchObject({ present: true, allowsAllCrawlersOnHome: true, rawBytes: 0 });
  });

  it("handles a missing status and body", () => {
    const facts = robotsFacts({ url: URL_, status: null });
    expect(facts).toMatchObject({ present: false, status: null, rawBytes: 0 });
  });

  it("does not include crawlDelaySeconds when there is none", () => {
    const facts = robotsFacts({ url: URL_, status: 200, body: "User-agent: *\nDisallow:\n" });
    expect("crawlDelaySeconds" in facts).toBe(false);
  });

  it("reports sizes for byte input and caps rawBytes accounting at the real size", () => {
    const body = Buffer.from("User-agent: *\nDisallow: /x\n");
    expect(robotsFacts({ url: URL_, status: 200, body }).rawBytes).toBe(body.byteLength);
  });
});
