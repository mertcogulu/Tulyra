import { describe, expect, it } from "vitest";
import { parseObj, parseStl, writeObj, writeStlAscii } from "@/tools/engineering/mesh";
import { layoutTimeline } from "@/tools/student/board";
import { parseHeaders } from "@/tools/web/headers";

const bytes = (s: string) => new TextEncoder().encode(s);

describe("headers copied from Chrome", () => {
  it("takes names and values from lines of their own", () => {
    const p = parseHeaders(":authority\nexample.com\n:method:\nGET\naccept\ntext/html, */*\nreferer\nhttps://example.com/a: b\n");
    expect(p.problems).toEqual([]);
    expect(p.kind).toBe("request");
    expect(p.headers.map((h) => [h.name, h.value, h.line])).toEqual([[":authority", "example.com", 1], [":method", "GET", 3], ["accept", "text/html, */*", 5], ["referer", "https://example.com/a: b", 7]]);
    expect(parseHeaders(":status:\n200\nserver:\nnginx").kind).toBe("response");
  });

  it("reads usual blocks as before", () => {
    expect(parseHeaders("X-Empty:\nHost: a.com").headers.map((h) => h.value)).toEqual(["", "a.com"]);
    expect(parseHeaders("Host: a.com\nAccept: b").headers).toHaveLength(2);
    expect(parseHeaders("GET / HTTP/1.1\nHost: a.com").startLine).toBe("GET / HTTP/1.1");
    expect(parseHeaders("some words here\nHost: a").problems).toEqual([{ line: 1, kind: "no_colon" }]);
  });
});

describe("meshes as other programs write them", () => {
  it("reads STL in capitals", () => {
    const t = "SOLID A\nFACET NORMAL 0 0 1\nOUTER LOOP\nVERTEX 0 0 0\nVERTEX 1.0E+00 0 0\nVERTEX 0 1 0\nENDLOOP\nENDFACET\nENDSOLID A\n";
    expect([...parseStl(bytes(t)).positions]).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });

  it("reads OBJ with remarks, carried-on lines and old line ends", () => {
    const want = [0, 0, 0, 1, 0, 0, 0, 1, 0];
    expect([...parseObj("v 0 0 0 # first\nv 1 0 0\nv 0 1 0\no part#1\nf 1 2 \\\n 3 # face\n").positions]).toEqual(want);
    expect(parseObj("v 0 0 0\nv 1 0 0\nv 0 1 0\no part#1\nf 1 2 3").name).toBe("part#1");
    expect([...parseObj("v 0 0 0\rv 1 0 0\rv 0 1 0\rf 1 2 3\r").positions]).toEqual(want);
  });

  it("writes coordinates that read back the same", () => {
    const positions = Float32Array.from([1234567.5, 0.1, -3e-8, 16777215, 1.0000001, 0, 7654321.5, 2.5, 1e20]);
    const mesh = { positions, name: "a", objects: 1 };
    expect(parseStl(bytes(writeStlAscii(mesh, "a"))).positions).toEqual(positions);
    expect(parseObj(writeObj(mesh, "a")).positions).toEqual(positions);
    expect(writeObj(mesh, "a")).toContain("v 1234567.5 0.1 -3.000000e-8");
  });
});

describe("long timelines", () => {
  const ticks = (start: string, end: string) => layoutTimeline([{ name: "a", start, end, progress: 0, group: "" }])!.ticks.map((t) => `${t.date.y}-${t.date.m}`);
  it("have marks with room between them", () => {
    expect(ticks("2026-01-01", "2026-12-31")).toHaveLength(12);
    expect(ticks("2026-02-01", "2034-12-31").slice(0, 3)).toEqual(["2026-4", "2026-7", "2026-10"]);
    expect(ticks("2026-02-01", "2056-12-31").slice(0, 2)).toEqual(["2027-1", "2028-1"]);
    expect(ticks("1024-01-01", "2026-12-31").length).toBeLessThan(61);
  });
});
