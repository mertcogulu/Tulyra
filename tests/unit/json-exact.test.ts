import { describe, expect, it } from "vitest";
import { exactText, parseExact, stringifyExact, tooLong } from "@/lib/json-exact";
import { csvToJson, inferValue, jsonToRows, uniqueHeaders } from "@/tools/data/csv";
import { editHeaders, mergeCsv } from "@/tools/data/csv-merge";
import { flattenJson, unflattenJson } from "@/tools/data/inspect";
import type { JsonValue } from "@/tools/data/csv";

describe("values that conversions used to lose", () => {
  it("keeps numbers as they are written, and the order of keys", () => {
    for (const s of ['{"id":12345678901234567890,"d":0.1234567890123456789,"z":1.50,"e":1E400}', '["1.50","\\"12345678901234567890\\"",-0,"a: 1"]', '{"b":1,"12345678901234567890":"x"}'])
      expect(stringifyExact(parseExact(s))).toBe(s);
    expect(stringifyExact(parseExact('{"b":1,"2024":2,"2023":[{"1":1.0}]}', true))).toBe('{"b":1,"2024":2,"2023":[{"1":1.0}]}');
    expect(exactText((parseExact("[1.50]") as string[])[0]!)).toBe("1.50");
    expect(() => parseExact("[01]")).toThrow();
    expect(() => parseExact("[1.]")).toThrow();
    // Text that has the marks itself is left alone.
    expect(parseExact('["\ue0005"]')).toEqual(["\ue0005"]);
    expect(parseExact('["\\uE0005", 1.50]')).toEqual(["\ue0005", 1.5]);
    expect([tooLong("0.1"), tooLong("0.000000000000000001"), tooLong("1.2345678901234567")]).toEqual([false, false, true]);
  });

  it("writes JSON as a table without rounding or losing columns", () => {
    const r = jsonToRows('[{"id":12345678901234567890,"2024":1.50,"__proto__":{"x":1},"a.b":1,"a":{"b":2}},{"id":"7","list":[1.10]}]', true);
    expect(r).toEqual({ ok: true, rows: [["id", "2024", "__proto__.x", "a.b", "a.b_2", "list"], ["12345678901234567890", "1.50", "1", "1", "2", ""], ["7", "", "", "", "", "[1.10]"]] });
    expect(jsonToRows('[{"toString":1},{"a":2}]', true)).toEqual({ ok: true, rows: [["toString", "a"], ["1", ""], ["", "2"]] });
  });

  it("writes a table as JSON without losing cells", () => {
    expect(uniqueHeaders(["a", "a", "a_2", "", "column_4"])).toEqual(["a", "a_3", "a_2", "column_4", "column_4_2"]);
    expect(inferValue("0.1234567890123456789")).toBe("0.1234567890123456789");
    const rows = [["ad", "2024", "__proto__"], ["x", "1", "2"], ["y", "3", "4", "", "fazla"], ["z", "", "", "", ""]];
    expect(stringifyExact(csvToJson(rows, { header: true, infer: true, keepOrder: true }))).toBe(
      '[{"ad":"x","2024":1,"__proto__":2},{"ad":"y","2024":3,"__proto__":4,"column_5":"fazla"},{"ad":"z","2024":null,"__proto__":null}]',
    );
  });

  it("merges files with cells beyond their header, and edits headers without repeating a name", () => {
    const o = { header: true, by: "name", sourceColumn: null } as const;
    expect(mergeCsv([{ name: "a", rows: [["x"], ["1", "2"]] }], o).rows).toEqual([["x", "column_2"], ["1", "2"]]);
    expect(editHeaders(["a", "A", "a_2"], {}, { case: "snake", ascii: true, unique: true })).toEqual(["a", "a_3", "a_2"]);
  });

  it("flattens and nests again exactly", () => {
    const o = { separator: ".", arrays: "dot" } as const;
    const flat = flattenJson(parseExact('{"a":{"id":12345678901234567890},"b":[1.50]}') as JsonValue, o);
    expect(stringifyExact(flat)).toBe('{"a.id":12345678901234567890,"b.0":1.50}');
    const back = unflattenJson(flat, o);
    expect(back.ok && stringifyExact(back.value)).toBe('{"a":{"id":12345678901234567890},"b":[1.50]}');
    expect({ ...flattenJson({ "a.b": 1, a: { b: 2 } }, o) }).toEqual({ "a.b": 1, "a.b_2": 2 });
  });
});
