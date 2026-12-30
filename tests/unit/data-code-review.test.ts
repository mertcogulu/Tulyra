import { describe, expect, it } from "vitest";
import { formatJson, parseJson } from "@/tools/dev/json-format";
import { formatSql } from "@/tools/dev/markup";
import { formatYaml, jsonToYaml, yamlToJson } from "@/tools/dev/yaml";

describe("SQL formatter", () => {
  /** On one line, so that only the spaces between the parts are compared. */
  const sql = (s: string) => formatSql(s, { indent: 2, keywordCase: "upper" }).replace(/\n\s*/g, " ").trim();
  it("keeps operators in one piece", () => {
    for (const op of ["&&", "@>", "<@", "#>>", "#>", "->>", "<=>", "<<", ">>", "~*", "!~", "!~*", "**", "||", "::", ":=", "?|", "@@", "+=", "=="]) expect(sql(`SELECT a ${op} b`)).toBe(op === "::" ? "SELECT a::b" : `SELECT a ${op} b`);
    expect(sql("select a%2, b=-1, c - -1, -d, @@rowcount, t.* from t")).toBe("SELECT a % 2, b = -1, c - -1, -d, @@rowcount, t.* FROM t");
  });
  it("keeps strings and numbers with their prefixes", () => {
    expect(sql("select N'ş', E'a\\nb', x'1F', 0x1F, 1_000, 1e5")).toBe("SELECT N'ş', E'a\\nb', x'1F', 0x1F, 1_000, 1e5");
  });
  it("finds the end of strings with backslashes in standard SQL and in MySQL", () => {
    expect(sql("select * from t where p = 'C:\\' and x = 'a  b'")).toBe("SELECT * FROM t WHERE p = 'C:\\' AND x = 'a  b'");
    expect(sql("select 'it\\'s  ok', 'b  c'")).toBe("SELECT 'it\\'s  ok', 'b  c'");
    expect(sql('select "a\\"b  c"')).toBe('SELECT "a\\"b  c"');
  });
  it("leaves function bodies, placeholders and temporary tables as they are", () => {
    expect(sql("create function f() returns int as $body$ select  'a  b' ; $body$ language sql")).toContain("$body$ select  'a  b' ; $body$");
    expect(sql("select * from t where a = %s and b = %(n)s and c = :id and d = $1 and e = ${x} and f = {{ y }}")).toBe("SELECT * FROM t WHERE a = %s AND b = %(n)s AND c = :id AND d = $1 AND e = ${x} AND f = {{ y }}");
    expect(sql("select a from #temp where b = 1")).toBe("SELECT a FROM #temp WHERE b = 1");
    expect(formatSql("select a # note\nfrom t", { indent: 2, keywordCase: "upper" })).toBe("SELECT\n  a # note\nFROM\n  t\n");
  });
});

describe("YAML writer", () => {
  const yaml = (json: string) => jsonToYaml(parseJson(json).root, { indent: 2, indentSequences: true }).text;
  it("writes an empty list or mapping on its own", () => {
    expect([yaml("[]"), yaml("{}"), yaml("[[]]")]).toEqual(["[]\n", "{}\n", "- []\n"]);
    expect(formatJson(yamlToJson(yaml("{}")).root, { indent: 2, sortKeys: false }).trim()).toBe("{}");
  });
  it("quotes texts that other programs read as dates or merges, but leaves written ones", () => {
    expect(yaml('["2026-12-30","2026-12-30 10:00:00","2026-12-30T10:00:00Z","<<","2026-12","30.12.2026"]')).toBe("- '2026-12-30'\n- '2026-12-30 10:00:00'\n- '2026-12-30T10:00:00Z'\n- '<<'\n- 2026-12\n- 30.12.2026\n");
    expect(formatYaml("a:   2026-12-30\n", { indent: 2, indentSequences: true })).toBe("a: 2026-12-30\n");
  });
});
