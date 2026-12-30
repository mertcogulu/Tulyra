import { describe, expect, it } from "vitest";
import { buildIcs, type IcsEvent } from "@/tools/dates/ics";
import { wallToUtc } from "@/tools/dates/timezone";
import { vtimezone } from "@/tools/dates/vtimezone";
import { splitBill } from "@/tools/finance/finance";
import { computeInvoice, emptyInvoice, parseInvoiceJson } from "@/tools/finance/invoice";

const event = (zone: string, y: number, m: number, d: number, h: number, over: Partial<IcsEvent> = {}): IcsEvent => {
  const utc = wallToUtc(zone, { y, m, d, h, min: 0 }).utc;
  return { uid: "u", title: "t", description: "", location: "", url: "", allDay: false, start: new Date(utc), end: new Date(utc + 3_600_000), startDate: "", endDate: "", repeat: "monthly", interval: 1, count: 0, until: "", zone, alarmMinutes: -1, stamp: new Date(0), ...over };
};

describe("repeating events keep their time of day", () => {
  it("in a zone without clock changes", () => {
    const s = buildIcs(event("Europe/Istanbul", 2027, 3, 1, 1, { until: "2027-12-31" }));
    expect(s).toContain("BEGIN:VTIMEZONE\r\nTZID:Europe/Istanbul\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0300\r\nTZOFFSETTO:+0300\r\nTZNAME:+0300\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT");
    expect(s).toContain("DTSTART;TZID=Europe/Istanbul:20270301T010000\r\nDTEND;TZID=Europe/Istanbul:20270301T020000\r\n");
    expect(s).toContain("UNTIL=20271231T205959Z");
  });

  it("in zones that change by rule", () => {
    const berlin = vtimezone("Europe/Berlin", 2027).join("\n");
    expect(berlin).toContain("DTSTART:20270328T020000\nTZOFFSETFROM:+0100\nTZOFFSETTO:+0200\nTZNAME:+0200\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\nEND:DAYLIGHT");
    expect(berlin).toContain("DTSTART:20271031T030000\nTZOFFSETFROM:+0200\nTZOFFSETTO:+0100\nTZNAME:+0100\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\nEND:STANDARD");
    const york = vtimezone("America/New_York", 2027).join("\n");
    expect(york).toContain("DTSTART:20270314T020000\nTZOFFSETFROM:-0500\nTZOFFSETTO:-0400\nTZNAME:-0400\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU");
    expect(york).toContain("BYMONTH=11;BYDAY=1SU");
    // South of the equator the year starts in summer time.
    expect(vtimezone("Australia/Sydney", 2027).slice(2, 6)).toEqual(["BEGIN:DAYLIGHT", "DTSTART:19700101T000000", "TZOFFSETFROM:+1100", "TZOFFSETTO:+1100"]);
  });

  it("in zones without a simple rule, by a list", () => {
    const lines = vtimezone("Asia/Jerusalem", 2027);
    expect(lines.some((l) => l.startsWith("RRULE"))).toBe(false);
    expect(lines.filter((l) => l === "BEGIN:DAYLIGHT")).toHaveLength(12);
  });

  it("and single events stay in UTC", () => {
    const s = buildIcs(event("Europe/Istanbul", 2027, 3, 1, 1, { repeat: "none" }));
    expect(s).toContain("DTSTART:20270228T220000Z");
    expect(s).not.toContain("TZID");
  });
});

describe("amounts", () => {
  it("of a saved invoice mean the same on a page in another language", () => {
    const inv = { ...emptyInvoice(), discount: "2,5", items: [{ description: "x", quantity: "1", unitPrice: "1.500", taxRate: "20" }] };
    const file = JSON.stringify({ ...inv, numbers: "tr" });
    const total = (locale: string) => {
      const i = parseInvoiceJson(file, locale)!;
      return computeInvoice(i.items, i.discount, "TRY", locale).total;
    };
    expect([total("tr"), total("en"), total("ru")]).toEqual([BigInt(175500), BigInt(175500), BigInt(175500)]);
    expect(parseInvoiceJson(JSON.stringify({ items: [{ unitPrice: "1.125" }], numbers: "en" }), "tr")!.items[0]!.unitPrice).toBe("1,125");
    // Files saved before this stay as they are.
    expect(parseInvoiceJson(JSON.stringify(inv), "en")!.items[0]!.unitPrice).toBe("1.500");
  });

  it("are split to the cent they are shown with", () => {
    expect(splitBill(1.005, 1)).toEqual([1.01]);
  });
});
