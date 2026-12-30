import { describe, expect, it } from "vitest";
import { eventFile } from "@/tools/qr/qr-content";

const stamp = new Date("2026-12-30T04:05:06.789Z");
const make = (lines: string[]) => eventFile(lines.join("\n"), "id", stamp).split("\r\n");

describe("eventFile", () => {
  it("wraps an event and adds what a calendar file needs", () => {
    expect(make(["BEGIN:VEVENT", "SUMMARY:Party", "END:VEVENT"])).toEqual(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Tulyra//QR code reader//EN", "BEGIN:VEVENT", "UID:id", "DTSTAMP:20261230T040506Z", "SUMMARY:Party", "END:VEVENT", "END:VCALENDAR", ""]);
  });

  it("keeps what the code has, and doesn't take an alarm's or a folded line for it", () => {
    const whole = ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "uid;X=1:own", "DTSTAMP:20200101T000000Z", "END:VEVENT", "END:VCALENDAR"];
    expect(make(whole)).toEqual([...whole, ""]);
    const out = make(["BEGIN:VEVENT", "SUMMARY:a", " UID:b", "BEGIN:VALARM", "UID:alarm", "END:VALARM", "END:VEVENT", "BEGIN:VEVENT", "DTSTAMP:20200101T000000Z", "END:VEVENT"]);
    expect(out.filter((l) => /^(UID|DTSTAMP)/.test(l))).toEqual(["UID:id", "DTSTAMP:20261230T040506Z", "UID:alarm", "UID:id-2", "DTSTAMP:20200101T000000Z"]);
  });

  it("leaves an unfinished event as it is", () => {
    expect(make(["BEGIN:VEVENT", "SUMMARY:a"])).toEqual(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Tulyra//QR code reader//EN", "BEGIN:VEVENT", "SUMMARY:a", "END:VCALENDAR", ""]);
  });
});
