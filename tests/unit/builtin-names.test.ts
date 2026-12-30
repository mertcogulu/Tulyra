import { describe, expect, it } from "vitest";
import { table } from "@/lib/table";
import { namedColor } from "@/tools/color/palette";
import { parseCron } from "@/tools/dev/cron";
import { decodeEntities, parseXml, xmlToJson } from "@/tools/dev/xml";
import { minifyHtml } from "@/tools/dev/markup";
import { imageMime } from "@/tools/engineering/gltf";
import { evaluate } from "@/tools/math/calc";
import { formatNumber } from "@/tools/office/num-format";
import { readRtf } from "@/tools/office/rtf";
import { cssColor } from "@/tools/office/text-color";
import { parseDeck } from "@/tools/student/cards";
import { trackerInfo } from "@/tools/url/tracking";
import { canonicalName } from "@/tools/web/headers";
import { checkCode } from "@/tools/web/hreflang";

const NAMES = ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__", "__defineGetter__"];

describe("names that every object has", () => {
  it.each(NAMES)("%s isn't found in a table", (name) => {
    expect(table({ a: 1 })[name]).toBeUndefined();
    expect(namedColor(name)).toBeNull();
    expect(cssColor(name)).toBeNull();
    expect(imageMime(`a.${name}`)).toBe("application/octet-stream");
    expect(typeof canonicalName(name)).toBe("string");
    expect(typeof (trackerInfo(name)?.kind ?? "")).toBe("string");
    expect(typeof ((checkCode(name) as { hint?: string }).hint ?? "")).toBe("string");
    expect(decodeEntities(`&${name};`)).toBe(`&${name};`);
    expect(parseCron(name).ok).toBe(false);
    expect(() => evaluate(name, { angle: "deg", decimalComma: false } as never)).toThrow();
    expect(parseDeck(`#separator:${name}\na\tb`).cards).toEqual([{ front: "a", back: "b" }]);
    expect(formatNumber(5, `[${name}]0`)?.color).toBeUndefined();
  });

  it("are ordinary names in documents", () => {
    const json = xmlToJson(parseXml("<a><constructor>1</constructor><toString>2</toString><__proto__>3</__proto__></a>"), { attributePrefix: "@", textKey: "#text", parseNumbers: false } as never);
    expect(JSON.stringify(json)).toBe('{"a":{"constructor":"1","toString":"2","__proto__":"3"}}');
    expect(minifyHtml("<constructor>a <b>b</b></constructor>", { removeComments: true, collapseWhitespace: true } as never)).toContain("<constructor>");
    const doc = readRtf(new TextEncoder().encode("{\\rtf1 a\\constructor b\\par}"));
    expect(JSON.stringify(doc)).toContain('"a');
    expect(JSON.stringify(doc)).not.toContain("native code");
  });
});
