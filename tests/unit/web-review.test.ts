import { describe, expect, it } from "vitest";
import { classify as ipKind, parseAddress } from "@/tools/net/ip";
import { classify } from "@/tools/qr/qr-content";
import { runRegex } from "@/tools/regex/regex";
import { contactHref } from "@/tools/student/resume";
import { buildUrl, parseUrl, stripTracking } from "@/tools/url/url";
import { canonicalize, DEFAULT_CANONICAL } from "@/tools/web/canonical";
import { formatHeaders, parseHeaders } from "@/tools/web/headers";
import { phoneHref, websiteHref } from "@/tools/web/signature";

describe("addresses without a scheme", () => {
  const p = (s: string) => {
    const u = parseUrl(s);
    return u && [u.addedScheme, u.hostname, u.port, u.pathname];
  };
  it("may have a port or letters of any language", () => {
    expect(p("example.com:8080/x")).toEqual([true, "example.com", "8080", "/x"]);
    expect(p("localhost:3000/a")).toEqual([true, "localhost", "3000", "/a"]);
    expect(p("örnek.com/x")).toEqual([true, "xn--rnek-4qa.com", "", "/x"]);
    expect([parseUrl("mailto:a@b.com")?.protocol, parseUrl("tel:123")?.protocol, parseUrl("word")]).toEqual(["mailto:", "tel:", null]);
    expect([websiteHref("example.com:8080"), websiteHref("mailto:a@b.com"), websiteHref("javascript:alert(1)")]).toEqual(["https://example.com:8080/", null, null]);
  });
});

describe("URL parts", () => {
  it("keep a plus sign outside the query, where it is a space", () => {
    const u = parseUrl("https://a.com/C++/x?q=a+b#c+d")!;
    expect([u.segments, u.params[0]!.value, u.hash]).toEqual([["C++", "x"], "a b", "c+d"]);
  });
  it("are joined with one question mark", () => {
    expect([buildUrl("https://a.com/?", [{ key: "a", value: "b" }]), buildUrl("https://a.com/?#t", [{ key: "a", value: "b" }])]).toEqual(["https://a.com/?a=b", "https://a.com/?a=b#t"]);
    expect(stripTracking("https://a.com/p?igsh=x&ysclid=y&srsltid=z&b=1#s", "tracking")!.url).toBe("https://a.com/p?b=1#s");
  });
  it("stay as written in a canonical address", () => {
    const c = (s: string, o = {}) => {
      const r = canonicalize(s, { ...DEFAULT_CANONICAL, ...o });
      return r.ok ? r.url : null;
    };
    expect(c("https://a.com/?q=a%20b&flag&utm_source=x")).toBe("https://a.com/?q=a%20b&flag");
    expect(c("https://a.com/?b=%20&a", { sortQuery: true })).toBe("https://a.com/?a&b=%20");
    expect(c("https://a.com/%C4%B0stanbul/ABC", { lowerPath: true })).toBe("https://a.com/%C4%B0stanbul/abc");
  });
});

describe("QR code contents", () => {
  it("keep plus signs and question marks in messages", () => {
    expect(classify("mailto:a@b.com?subject=C++&body=ok?%20yes")).toEqual({ kind: "email", to: "a@b.com", subject: "C++", body: "ok? yes" });
    expect(classify("mailto:a@b.com")).toEqual({ kind: "email", to: "a@b.com", subject: "", body: "" });
    expect(classify("sms:+90532?body=1+1=2?")).toEqual({ kind: "sms", number: "+90532", message: "1+1=2?" });
  });
  it("read contact cards with grouped lines, as phones write them", () => {
    expect(classify("BEGIN:VCARD\nFN:A\nitem1.TEL;type=pref:+90532\nitem2.EMAIL:a@b.com\nEND:VCARD")).toMatchObject({ kind: "vcard", phones: ["+90532"], emails: ["a@b.com"] });
  });
});

describe("other web tools", () => {
  it("leave the inland zero out of international phone links", () => {
    expect([phoneHref("+90 (0)532 123 45 67"), contactHref("+90 (0)532 123 45 67"), phoneHref("(0)532 123 45 67")]).toEqual(["tel:+905321234567", "tel:+905321234567", "tel:05321234567"]);
  });
  it("name regex groups in any language", () => {
    expect(runRegex("(?<yıl>\\d+)-(?<ay>\\d+)(?<!x)", "g", "2026-12", null).groupNames).toEqual(["yıl", "ay"]);
  });
  it("write any header name, and join cookies with semicolons", () => {
    const h = parseHeaders("constructor: a\nCookie: a=1\nCookie: b=2");
    const o = { nameCase: "keep", sort: false, dropPseudo: true } as const;
    expect(JSON.parse(formatHeaders(h, { ...o, output: "json" }))).toEqual({ constructor: "a", Cookie: ["a=1", "b=2"] });
    expect(formatHeaders(h, { ...o, output: "fetch" })).toContain('"constructor": "a",\n  "Cookie": "a=1; b=2"');
  });
  it("know the second IPv6 documentation block", () => {
    expect([ipKind(6, parseAddress("3fff::1")!.value), ipKind(6, parseAddress("3fff:1000::1")!.value)]).toEqual(["documentation", "global"]);
  });
});
