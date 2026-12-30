import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeBzip2 } from "@/tools/archive/bzip2";
import { inflate64 } from "@/tools/archive/deflate64";
import { open7z, SevenZipExtractor } from "@/tools/archive/sevenzip";
import { decryptEntry } from "@/tools/archive/zip-crypto";
import { extractEntry, listZip } from "@/tools/archive/zip-reader";

// One text file, packed by 7-Zip 26 with each method.
const DEFLATE64 = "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";
const BZIP2 = "UEsDBC4AAAAMAPs5nl2/rYG6fAQAACE5AAAFAAAAYS50eHRCWmg5MUFZJlNZ0adoagAKmNusABBABH/wCAAiBhcAAACgBA4AMAcAGATKUVKlUpALAiqf7BCVJB6gAwSmapqmFUAAYAqapVABk9TaANMr7e9YO+A+fmheP5IrchD+2aFW9svqjwHplirEBTVisaEGzYOWdY46xhqXW40O3KsFbYKjhTkGbWsbERuRIvs0Kdm5fVksO3LNWLBxyzWS8Yk2Dl0A69Ywy6m20O3LGpiwU7HN3g3qV7T4jshDzdAW9st9Vuxzl4aBsJy7FY7iyaoefaOPJnErrsbZ7VYK26BTsFRG+6wsywLAsFOx8Y7jydKHLtHHWTil1uNcbzLBW2P7zxsWyFshGyxNkLbITZCbLFssTZCYWLZC2QtkJshbLFmyxaFC0KFYkLQoW0KFCWKFCyEhQkIhIViIUJChLFCQoUKFneGN/gxvIMbqGN1DG7+5eCcVznFznOdOncuXOQFAUAAKAoAWD+n6sfUu5un6mfQdDNeGlt9xFDTm/G9nVZNr1WCnViin8WCnViym7t5u83DPj8TAtrDAtrDBawwsrcwiuYEi0wtUMIqYSLq9d75PJO/OeXs3pm5bNbQlbTW9de4vHbKdF1YNJ1deaSvNIV5um7u7Mwd1MLawwJVDJVzAVcMJVMLVzAauYSVphbTlbvqOeghWb0d+2rXDj6t0LFIOTE9Ku83ZJWc0iPNJXmkrzTmk3d3MPZ00wLawwLK0wGLTC1cwLFuYDFuYVUwbWGDF+F8kL31Oe896dvvXvnPE2t0Ya9x3LTE8JQJTqwUxYFlOrCT+LB5pJu7u7J884yqq4DVAqsVWsCiQbqqIBv4qgQYc1egObVv3Sbzmam36iurMddybmurBVOrBTqwU6sUU6sFBnNI7zZ6BJzqNYrgKuBGsiqok1ZJBKrvXZbtbM0ln2e8uNOu4YaOnIvm76SvNJXmsq80leaSvNI80nHdHb0oEtYAxSLmEqgSLQJay1uyaIKOyjvvCa5725Xuq1MPL1dwWqQMyQhCZJPQPkdkrMCKgKsawCJJJNEG7JuqoWDvaZ5XLvvLy7N6e7LfV4Xzsm889nnvElSVJXIVJWpFffEwtrLVqy1wJK3AayrAG1gCqtOj3rvx7luejoZ54aW37iKGnPdk2rBq6kqSpCpGxR777cBisWASVoCrgNrMCqtWVlXeb6zrslfPN3v0vMB3t4En3J5mY/Ht3Hsfu3kwQctUDSQJOvb7jwIL6d3Na443ByjebvDaFSon1bt8qKpUqTnV1coHyzcd483bCM2ZuZmZnbvIjhq23SNtOau7b7a4QPJW1vJWgg02EAyhkS6bxAwnJmbz0b1dSaEXPZxZzcQ0Rxy5JJJUkMkMCzV23fdndgzeCBcQ5b2IHM7bdxxrcRrKmKyCsgsxPd0LFOrXHHFCIzIJJJJUpPnXzvvtLer1586l8fP5AMDP8AMDPzAMDP7BjegY3AxugY3mGN5BjeoY3UMb1DGgxv0GN+AxuwY3YGN2DG+AxvqGN7BjdgxvkXckU4UJDRp2hqFBLAQI/Ay4AAAAMAPs5nl2/rYG6fAQAACE5AAAFACQAAAAAAAAAIICkgQAAAABhLnR4dAoAIAAAAAAAAQAYANBa7hMMmN0BAAAAAAAAAAAAAAAAAAAAAFBLBQYAAAAAAQABAFcAAACfBAAAAAA=";
const LZMA = "UEsDBD8AAgAOAPs5nl2/rYG6BwQAACE5AAAFAAAAYS50eHQaAQUAXQBAAAAAKZhKjGOIdAwBl6W2UQVQR8Bl9AqZqrT6uO2igmOcThBq/qihohk8i7ohrgXHE3cPONd7gGK2WxsI5ognIcsFf2wUh5Rf/sWqnw9kewn5hsLLtbQ16UGdiCVzNHalMAurz+XKxlekvRpGqDhNErtMkedU/ks2RIB4Rr+KTCl883DKxSblCa2mr0srarUxnN8IaOeTAVG8yPH+JLq6faxkf0FiXPiivimBIFWApuGfyqyXXFGP91Z9HIe5Jcjv2vZisYua7fd23zHB+ndgGl94L1GGNi/6wNMo3sN45mk3L3foMoVVzhbk1hk0C+j5lrJdY+b0J9M35r8cRmM+GfV6vaQ58i1f/cjUqO9iP4up6oWMIIQx+jA9T7oU663ghknj0XtTNfqLGWAV7xZoBAGxzLpufAn574+ZeeW77YnnPncsYVd9eUKRk8tjTmHGHXqhX8Ctg8QcQiAAr5tQoVRQvkoJFt8kWn7+bwJ42w2wnHmPl0W4iURzg8KE4jXHUMeKpkID93jxbL+0QTpRHslq14554UhXzwWPAIlBSQvuU2Upy7FLjokXxmJR2QBQdufLm4oZVTyDn3yifVBqrooGaGfFup4VBSuxogY9jkDbigl5irJWhV1uZtSJh43blpkIAgo5H90LKn0yG+FcDV76V1BkKfwtA4+lh8WalplmLIaEYtr0ckAIQ24fRFYEtm0sljKYL8IYplOb5Xi45Dsj3pSLvs1Ttey0Y8H02VJjJyfsJhPtnRWOl2/GRPp6xZZaquDLmEVrwb7tB7MbJRoUKviIYbwGglfTQQPXRJ4LpVwks6sJIGbw06l4A3CvnxAJBhaJj/cPYpOD4f4uPvyFc5Ena/d5MX4myPw8A8uZ2ZsnU07++6Hkj23aZ+6DF9cTwHVQQNVM5ZYha5yXuWbG2Q6M6ibQIzE3ESE3FreHPGLRF1VuVXbGaxPFd5Vf3PlqkW6ja+WYmFIYzbuF7+bPSVIronhMNyYHPbALCf93WLvY34ZRT6LJNLBM03qqeOELMt7F1lT9RrM/dwhbInQOiTOqHbjo3QBq/KbGdYyK7oyIVn/827P9CyVMdA7zcVybSgj/3MxAXDs64V2Zr5cFWMpWhcODCOZsiAS1ThMVJH6eVZnQzpX4ymh5Am3ROj0tkKP0xDWyekUk5IihAqM5Uo4A7iMIEtZRpDswfcVGlmOrgL96gjoD1LYogYrsPFXq7jiVqTU0HktG/RtwJpmAWnfFeCnT72iGSKQAXMKVpeXeie6opbu0Y/PGUMVf6+QhkEEVRM0mTHNBSX9eyvP23PiU+h1hppMfULIvOv+mZEZlFWedkFPRshUW9rNgA5jyLRMR5tCkCi//8vWSAFBLAQI/Az8AAgAOAPs5nl2/rYG6BwQAACE5AAAFACQAAAAAAAAAIICkgQAAAABhLnR4dAoAIAAAAAAAAQAYANBa7hMMmN0BAAAAAAAAAAAAAAAAAAAAAFBLBQYAAAAAAQABAFcAAAAqBAAAAAA=";
const BZIP2_AES = "UEsDBDMAAQBjAPs5nl0AAAAApgQAACE5AAAFAAsAYS50eHQBmQcAAgBBRQMMALSeEfaqb0fc7okrsstBp7U94b6g2K+AJ6GD3jqGqv/DdSemeuwt1V25GCwYh+KFt61JLLXAKmD1H/W6DRSAE5tss4tdBCMsYsZ0OXaBaSjHKP4TJOJoJSWhyW7+80OLddHwePFJgm9o6peWxgvykhp6sVsBn74RFVHoR5WbzT3H8iiboxokhFREGi8q9UWfLTX6MZL0/wL3HPSHHRJs4zdGfpbtsQimF4QK2KA3/ivc4skj1/by1ejAxYqx7H9OgNCIpWQebXs8lEBG4TAUjHGBMVq9QfySNsKfTzs9Yt4Y3rE4e/7BolHjNxQZOHRPvmJnLBEv4pW7UIjx44NEF1jNoNFeoL+pz+5N7m8LsCxihVGK+DKHjd3HqmGD/iJm83KhEs+/fALLqmcHwvSAZr9PdiwU+z49ToF7pRUimULv65W3XC2vo4mtjAxmZdJ7u3cwYEdOlx2FtXJGLhNLHVMC27r9iK+Azz/zPQMjyfL7SiuZDBsV6g7Lb87a27w2vHc7R+sM5M+qSOq3z2e63JyvQu1qYFwZsAG8bV9mU+T73msrCBLJdUea5EMH1DNKUeJ86diO7iBwSCj9/3ckXCuIb0zxBXGkDe0nO+PP80ECsO5I44N2i7JoNq2TReyOLRB2M52iEVfuCI3YiWtYoS/DJo2HJ0sQdYS8RA89T/u0KfS+hxNqOU8LC8AUgxamEfdwzlJ4rJV8+UnohaVk5Zpsv0GZgW2TWygvf6Wbz1UJGaBVjVVUk+qHBvlQUDtrOKtvG1O2Lp6sDwf4E7Dvt3nSdyHjGbopSS9Voq8KEQ7eFcTDTYf2jWR2K0piQiES6Lq/aM2+838l5yk22xJ3j8lRu30K3MIFCpkz4K/y/xFvRMdwqL8eZSFZ24GbIOkZJNcWleQrUNPnIWp+TdYqIrIdDjL/Ars7SmIDcOAGU7U/l4WwEWCzG8+bY1oWDjkU8Ja8T/gkmCGCwb0iAodN/QmBvUlMihytHlc/YJfJzXwwrIeG7XZ3ZhZ7CW2d1J0pGv0ZfwvrvAavlH62iycP8rGQZuZhYryA4nvCAcNbcjNL5Tm9CeExg3+1rh40mrR98DjXZcFe6YxiBXYhGg5Ikvkn7yqVcJzfDgaThoIXaquaGYPnuhzCW/CT/VLGH0a/yRQ6tHiWn5sGMcxNa0wXE6Q/OCvTtY98qC6aOXiR9CFw1h4v4QtJMF7SnGJAuaLPTzSmmnxJcP8mgF7TNX6mKaE4c09V9VYRWZ+C1ngSDTKqSF+W91ecr8VomDrWW4khXY8UpDdBYIUMn/p0EWO8ReHcUN6vVuTZqSQdDzmCVkk1ehKqUwVJVTxOfkGKrYQUPkGhtvMowrqjzzYvhECGMGzsn0fg/7ioFSGIa0QaIjAH0nJmFFH5c6LSsPRlpMjqwRCrT/zOi3+2Q2D4bh5yfkRzS73zh7fBRuOq0Ok0YJD45HdSj4en8bjnnwFuU0l12CMaQXKkpEWWzTH3+Tdon8uAQrECWHOzY7Qn/SJlgvszvyFKbYWEeTItPHjwsnfEdGIT3LkGirlvxH2da6gmnTgpawomAUXpPKsofK7pfKjp/h2W201NUEsBAj8DMwABAGMA+zmeXQAAAACmBAAAITkAAAUALwAAAAAAAAAggKSBAAAAAGEudHh0CgAgAAAAAAABABgA0FruEwyY3QEAAAAAAAAAAAAAAAAAAAAAAZkHAAIAQUUDDABQSwUGAAAAAAEAAQBiAAAA1AQAAAAA";
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));
const TEXT = Array.from({ length: 400 }, (_, i) => `Satır ${i}: elma, armut ve ğüş ${(i * i) % 97}\n`).join("");
const text = (b: Uint8Array) => new TextDecoder().decode(b);
/** What bzip2 makes of an empty file. */
const EMPTY = "QlpoORdyRThQkAAAAAA=";

describe("ZIP methods beyond Deflate", () => {
  it.each([
    [9, DEFLATE64],
    [12, BZIP2],
    [14, LZMA],
  ])("unpacks method %i", (method, file) => {
    const zip = bytes(file);
    const [entry] = listZip(zip).entries;
    expect(entry).toMatchObject({ method, supported: true });
    expect(text(extractEntry(zip, entry!))).toBe(TEXT);
  });

  it("unpacks them in encrypted archives too", async () => {
    const zip = bytes(BZIP2_AES);
    const r = await decryptEntry(zip, listZip(zip).entries[0]!, "gizli");
    expect(r.ok && text(r.data)).toBe(TEXT);
  });

  it.each([DEFLATE64, BZIP2, LZMA])("refuses damaged data", (file) => {
    const good = bytes(file);
    const [entry] = listZip(good).entries;
    for (let at = 40; at < 40 + entry!.compressedSize - 6; at += 7) {
      const zip = good.slice();
      zip[at]! ^= 0x55;
      let out = TEXT;
      try {
        out = text(extractEntry(zip, entry!));
      } catch (e) {
        expect(e).toMatchObject({ code: "corrupt_archive" });
      }
      expect(out).toBe(TEXT);
    }
  });

  it("unpacks BZip2 in 7z", async () => {
    const load = (name: string) => open7z(new Uint8Array(readFileSync(`tests/fixtures/7z/${name}`)), { maxEntries: 1000 });
    const read = async (name: string) => {
      const a = await load(name);
      const x = new SevenZipExtractor(a);
      return text(await x.extract(a.entries.find((e) => e.path === "docs/report.txt")!));
    };
    expect(await read("bzip2.7z")).toBe(await read("store.7z"));
  });
});

describe("decoders on their own", () => {
  it("read an empty stream, and streams one after another", () => {
    const empty = bytes(EMPTY);
    expect(decodeBzip2(empty, 0)).toHaveLength(0);
    const zip = bytes(BZIP2);
    const [e] = listZip(zip).entries;
    const start = 30 + e!.rawName.length;
    const stream = zip.subarray(start, start + e!.compressedSize);
    const twice = new Uint8Array([...stream, ...stream]);
    expect(text(decodeBzip2(twice, e!.size * 2))).toBe(TEXT + TEXT);
  });

  it("hold to the announced size", () => {
    const zip = bytes(BZIP2);
    const [e] = listZip(zip).entries;
    const stream = zip.subarray(30 + e!.rawName.length);
    expect(() => decodeBzip2(stream, e!.size - 1)).toThrow(/longer/);
    expect(() => inflate64(new Uint8Array([3, 0]), 5)).toThrow(/shorter/);
    expect(inflate64(new Uint8Array([3, 0]), 0)).toHaveLength(0);
  });
});
