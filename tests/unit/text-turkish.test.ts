import { describe, expect, it } from "vitest";
import { smsTurkish } from "@/tools/text/counters";
import { extractEmails, extractPhones } from "@/tools/text/extract";
import { transformText } from "@/tools/text/transform";
import { textStats } from "@/tools/text/word-count";
import { DEFAULT_SLUG, slugify } from "@/tools/web/slug";

describe("text tools with Turkish and Russian text", () => {
  it("keep acronyms that have an ending", () => {
    const t = (s: string, mode: "title" | "sentence", locale = "tr", keepCapitals = true) => transformText(s, mode, { locale, keepCapitals }).text;
    expect(t("NATO'nun kararı ve ankara'nın PDF’leri", "title")).toBe("NATO'nun Kararı Ve Ankara'nın PDF’leri");
    expect(t("bugün NATO'nun kararı açıklandı", "sentence")).toBe("Bugün NATO'nun kararı açıklandı");
    expect(t("the NASA's report of O'BRIEN here", "title", "en")).toBe("The NASA's Report Of O'BRIEN Here");
    expect(t("NATO'nun kararı bugün", "title", "tr", false)).toBe("Nato'nun Kararı Bugün");
  });

  it("don't take dates with an hour or amounts for phone numbers", () => {
    const phones = (s: string) => extractPhones(s, { unique: false, sort: false }).map((h) => h.raw);
    expect(phones("Toplantı 23.12.2026 14:30, tutar 1.234.567 TL, 12 345 678 ₽, 1.234.567,89, 2026-12-23 14:30")).toEqual([]);
    expect(phones("Tel: 0532 123 45 67, +90 (212) 555 12 34, 444 0 123, 8 800 555 35 35, 216.555.1234")).toEqual(["0532 123 45 67", "+90 (212) 555 12 34", "444 0 123", "8 800 555 35 35", "216.555.1234"]);
  });

  it("write addresses in small letters", () => {
    expect(extractEmails("BİLGİ@FİRMA.COM.TR", { unique: false, sort: false, lowercase: true })).toEqual([{ email: "bilgi@firma.com.tr", domain: "firma.com.tr" }]);
  });

  it("count sentences alike in both counters", () => {
    expect(textStats("Dr. Ayşe geldi. Elma, armut vb. aldı.", "tr").sentences).toBe(2);
    expect(textStats("", "tr").sentences).toBe(0);
  });

  it("count SMS parts with the Turkish table", () => {
    expect(smsTurkish("Merhaba")).toBeNull();
    expect(smsTurkish("ş 👍")).toBeNull();
    expect(smsTurkish("Yarın görüşürüz")).toEqual({ segments: 1, perSegment: 155, remaining: 138 });
    expect(smsTurkish("ş" + "a".repeat(153))).toMatchObject({ segments: 1, remaining: 0 });
    expect(smsTurkish("ş" + "a".repeat(154))).toMatchObject({ segments: 2, remaining: 142 });
  });

  it("make slugs from letters in two parts and keep Turkish ones", () => {
    const parts = (s: string) => slugify(s.normalize("NFD")).slug;
    expect([parts("Чёрный йогурт"), parts("Şişli Iğdır İzmir")]).toEqual(["chyornyy-yogurt", "sisli-igdir-izmir"]);
    expect(slugify("IĞDIR'da İŞ ilanı", { ...DEFAULT_SLUG, unicode: true }).slug).toBe("ığdırda-iş-ilanı");
  });
});
