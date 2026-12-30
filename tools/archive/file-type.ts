/**
 * Identify a file's real format from its content ("magic bytes"), not its
 * name. Binary formats are matched by their signatures; ZIP-based formats
 * (Office, OpenDocument, EPUB, JAR, APK) by the names inside; text by decoding
 * it and looking at how it starts. Names live in the message files, by `id`.
 */
import { table } from "@/lib/table";
import { findPdfHeaderOffset } from "@/lib/validation/signatures";
import { listZipBlob } from "./archive-inspect";

export interface Detection {
  /** Key of the localized format name. */
  id: string;
  mime: string;
  /** Usual extensions, most common first; empty for formats that usually have none. */
  extensions: string[];
}

/** Bytes read from the start of each file: enough for ISO 9660 (offset 32 769) and TAR. */
export const HEAD_BYTES = 40 * 1024;

const d = (id: string, mime: string, ...extensions: string[]): Detection => ({ id, mime, extensions });

function at(b: Uint8Array, offset: number, sig: readonly number[]): boolean {
  if (b.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (b[offset + i] !== sig[i]) return false;
  return true;
}
const ascii = (b: Uint8Array, offset: number, len: number) => String.fromCharCode(...b.subarray(offset, offset + len));
const has = (b: Uint8Array, offset: number, s: string) => b.length >= offset + s.length && ascii(b, offset, s.length) === s;

/** ISO BMFF (MP4, MOV, HEIC, AVIF…): the major and compatible brands of the ftyp box. */
function ftypBrands(b: Uint8Array): string[] | null {
  if (!has(b, 4, "ftyp") || b.length < 16) return null;
  const size = Math.min(((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0, b.length);
  const brands = [ascii(b, 8, 4)];
  for (let p = 16; p + 4 <= size; p += 4) brands.push(ascii(b, p, 4));
  return brands;
}

function fromFtyp(brands: string[]): Detection {
  const major = brands[0]!;
  if (brands.some((x) => x === "avif" || x === "avis")) return d("avif", "image/avif", "avif");
  if (brands.some((x) => /^he[iv][cxms]$/.test(x))) return d("heic", "image/heic", "heic");
  if (brands.includes("mif1") || brands.includes("msf1")) return d("heif", "image/heif", "heif");
  if (major === "qt  ") return d("mov", "video/quicktime", "mov");
  if (major.startsWith("M4A") || major.startsWith("M4B")) return d("m4a", "audio/mp4", "m4a", "m4b", "m4r");
  if (major.startsWith("3g")) return d("3gp", "video/3gpp", "3gp", "3g2");
  if (major === "crx ") return d("cr3", "image/x-canon-cr3", "cr3");
  return d("mp4", "video/mp4", "mp4", "m4v");
}

/** Detect from the first bytes alone. ZIP-based formats come back as plain "zip". */
export function detectHead(b: Uint8Array): Detection | null {
  // Documents
  if (findPdfHeaderOffset(b) >= 0) return d("pdf", "application/pdf", "pdf");
  if (has(b, 0, "{\\rtf")) return d("rtf", "application/rtf", "rtf");
  if (has(b, 0, "%!PS")) return d("ps", "application/postscript", "ps", "eps");
  if (at(b, 0, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return d("ole", "application/x-ole-storage", "doc", "xls", "ppt", "msg", "msi");
  // Images
  if (at(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return d("png", "image/png", "png");
  if (at(b, 0, [0xff, 0xd8, 0xff])) return d("jpeg", "image/jpeg", "jpg", "jpeg", "jpe", "jfif");
  if (has(b, 0, "GIF87a") || has(b, 0, "GIF89a")) return d("gif", "image/gif", "gif");
  if (has(b, 0, "RIFF") && has(b, 8, "WEBP")) return d("webp", "image/webp", "webp");
  if (has(b, 0, "BM") && b.length > 14 && [12, 40, 52, 56, 64, 108, 124].includes(b[14]!) && b[15] === 0) return d("bmp", "image/bmp", "bmp", "dib");
  if (at(b, 0, [0x49, 0x49, 0x2a, 0x00]) || at(b, 0, [0x4d, 0x4d, 0x00, 0x2a])) return d("tiff", "image/tiff", "tif", "tiff", "dng", "nef", "cr2", "arw");
  // The first entry of an icon: a zero byte, and a picture that starts after the list. Old Mac fonts begin alike.
  if (at(b, 0, [0, 0, 1, 0]) && b.length > 5 && b[4]! + b[5]! > 0 && (b.length < 22 || (b[9] === 0 && (b[18]! | (b[19]! << 8) | (b[20]! << 16)) >= 22))) return d("ico", "image/vnd.microsoft.icon", "ico");
  if (has(b, 0, "8BPS") && at(b, 4, [0, 1])) return d("psd", "image/vnd.adobe.photoshop", "psd");
  if (at(b, 0, [0xff, 0x0a]) || at(b, 0, [0, 0, 0, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a])) return d("jxl", "image/jxl", "jxl");
  const brands = ftypBrands(b);
  if (brands) return fromFtyp(brands);
  if (has(b, 0, "icns") && b.length > 8) return d("icns", "image/icns", "icns");
  if (at(b, 0, [0x76, 0x2f, 0x31, 0x01])) return d("exr", "image/x-exr", "exr");
  if (has(b, 36, "acsp")) return d("icc", "application/vnd.iccprofile", "icc", "icm");
  // Audio and video
  if (has(b, 0, "RIFF") && has(b, 8, "WAVE")) return d("wav", "audio/wav", "wav");
  if (has(b, 0, "RIFF") && has(b, 8, "AVI ")) return d("avi", "video/x-msvideo", "avi");
  if (at(b, 0, [0x1a, 0x45, 0xdf, 0xa3])) return ascii(b, 0, 64).includes("webm") ? d("webm", "video/webm", "webm", "weba") : d("mkv", "video/matroska", "mkv", "mka");
  if (has(b, 0, "OggS") && b[4] === 0) {
    const head = ascii(b, 0, 128);
    if (head.includes("OpusHead")) return d("opus", "audio/ogg", "opus", "ogg");
    if (head.includes("theora")) return d("ogv", "video/ogg", "ogv");
    return d("ogg", "audio/ogg", "ogg", "oga");
  }
  if (has(b, 0, "fLaC")) return d("flac", "audio/flac", "flac");
  if (has(b, 0, "MThd") && at(b, 4, [0, 0, 0, 6])) return d("midi", "audio/midi", "mid", "midi");
  if (has(b, 0, "FORM") && (has(b, 8, "AIFF") || has(b, 8, "AIFC"))) return d("aiff", "audio/aiff", "aif", "aiff");
  if (has(b, 0, "ID3")) return d("mp3", "audio/mpeg", "mp3");
  if (b[0] === 0xff && b.length > 1 && (b[1]! & 0xf6) === 0xf0) return d("aac", "audio/aac", "aac");
  // Layer II or III with a possible bit rate and sampling rate; FF FE is the byte order mark of UTF-16 text.
  if (b[0] === 0xff && b.length > 2 && (b[1]! & 0xe0) === 0xe0 && [1, 2].includes((b[1]! >> 1) & 3) && b[2]! >> 4 !== 15 && ((b[2]! >> 2) & 3) !== 3) return d("mp3", "audio/mpeg", "mp3");
  if (at(b, 0, [0, 0, 1, 0xba])) return d("mpeg", "video/mpeg", "mpg", "mpeg", "vob");
  // Transport stream packets are 188 bytes, each starting with 0x47 ("G"); text can't hold the binary between them.
  if (b[0] === 0x47 && b[188] === 0x47 && (b.length < 377 || b[376] === 0x47) && b.subarray(0, 188).some((x) => x < 9)) return d("ts", "video/mp2t", "ts", "mts", "m2ts");
  if (has(b, 0, "FLV") && b[3] === 1) return d("flv", "video/x-flv", "flv");
  // Archives and compressed files
  if (at(b, 0, [0x50, 0x4b]) && (at(b, 2, [3, 4]) || at(b, 2, [5, 6]) || at(b, 2, [7, 8]))) return d("zip", "application/zip", "zip");
  if (at(b, 0, [0x1f, 0x8b, 0x08])) return d("gzip", "application/gzip", "gz", "tgz");
  if (has(b, 0, "BZh") && b[3]! >= 0x31 && b[3]! <= 0x39) return d("bzip2", "application/x-bzip2", "bz2", "tbz2", "tbz");
  if (at(b, 0, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return d("xz", "application/x-xz", "xz", "txz");
  if (at(b, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return d("7z", "application/x-7z-compressed", "7z");
  if (has(b, 0, "Rar!\x1a\x07")) return d("rar", "application/vnd.rar", "rar");
  if (at(b, 0, [0x28, 0xb5, 0x2f, 0xfd])) return d("zstd", "application/zstd", "zst");
  if (has(b, 0, "MSCF")) return d("cab", "application/vnd.ms-cab-compressed", "cab");
  if (has(b, 0, "!<arch>\n")) return has(b, 8, "debian-binary") ? d("deb", "application/vnd.debian.binary-package", "deb", "udeb") : d("ar", "application/x-archive", "a", "lib");
  if (has(b, 0, "xar!")) return d("xar", "application/x-xar", "pkg", "xar", "xip");
  if (has(b, 257, "ustar")) return d("tar", "application/x-tar", "tar");
  if (has(b, 0x8001, "CD001")) return d("iso", "application/x-iso9660-image", "iso");
  // Programs, data and fonts
  if (has(b, 0, "bplist0")) return d("bplist", "application/x-bplist", "plist", "strings", "webarchive", "nib");
  if (at(b, 0, [0xde, 0x12, 0x04, 0x95]) || at(b, 0, [0x95, 0x04, 0x12, 0xde])) return d("mo", "application/x-gettext-translation", "mo", "gmo");
  if (has(b, 0, "SQLite format 3\0")) return d("sqlite", "application/vnd.sqlite3", "sqlite", "sqlite3", "db");
  if (at(b, 0, [0x00, 0x61, 0x73, 0x6d])) return d("wasm", "application/wasm", "wasm");
  if (at(b, 0, [0x7f, 0x45, 0x4c, 0x46])) return d("elf", "application/x-elf", "so", "o", "elf");
  if ([[0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe]].some((s) => at(b, 0, s))) return d("macho", "application/x-mach-binary", "dylib", "bundle");
  if (at(b, 0, [0xca, 0xfe, 0xba, 0xbe]) && b.length >= 8) {
    // Java classes store a version (45+) here; universal Mach-O binaries a small architecture count.
    const n = (b[4]! << 24) | (b[5]! << 16) | (b[6]! << 8) | b[7]!;
    return n >= 45 ? d("class", "application/java-vm", "class") : d("macho", "application/x-mach-binary", "dylib", "bundle");
  }
  if (has(b, 0, "MZ")) return d("exe", "application/vnd.microsoft.portable-executable", "exe", "dll", "sys", "scr");
  if (has(b, 0, "dex\n")) return d("dex", "application/vnd.android.dex", "dex");
  if (has(b, 0, "wOFF")) return d("woff", "font/woff", "woff");
  if (has(b, 0, "wOF2")) return d("woff2", "font/woff2", "woff2");
  // Fonts: the table count that follows the tag is small, which rules out text that happens to start alike.
  const tables = b.length >= 6 ? (b[4]! << 8) | b[5]! : 0;
  if (has(b, 0, "OTTO") && tables > 0 && tables < 100) return d("otf", "font/otf", "otf");
  if ((at(b, 0, [0, 1, 0, 0]) || has(b, 0, "true")) && tables > 0 && tables < 100) return d("ttf", "font/ttf", "ttf");
  if (has(b, 0, "ttcf")) return d("ttc", "font/collection", "ttc");
  if (at(b, 34, [0x4c, 0x50]) && [1, 2].includes(b[10]!) && b[11] === 0) return d("eot", "application/vnd.ms-fontobject", "eot");
  if (has(b, 0, "glTF") && b[4] === 2) return d("glb", "model/gltf-binary", "glb");
  return detectText(b);
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
/** The text from its first tag on, when only comments and blanks come before it. */
function markupStart(t: string): string {
  let i = 0;
  while (t.startsWith("<!--", i)) {
    const end = t.indexOf("-->", i + 4);
    if (end < 0) break;
    i = end + 3;
    while (/\s/.test(t[i] ?? "")) i++;
  }
  return i ? t.slice(i) : t;
}
/** Control characters that text files don't hold. */
const CONTROLS = /[\0-\x08\x0e-\x1f\x7f]/g;

/**
 * Text in an older one-byte encoding (Windows-1254, ISO 8859-9, Windows-1251…): no control characters at all, and
 * enough ASCII for spaces and signs. Short pieces of random data can look alike, so those need to be mostly ASCII.
 */
function oldText(b: Uint8Array): string | null {
  let ascii = 0;
  for (const x of b) {
    if (x === 0x7f || (x < 32 && !(x >= 9 && x <= 13))) return null;
    if (x < 0x7f) ascii++;
  }
  const share = ascii / b.length;
  return share >= (b.length < 64 ? 0.7 : 0.05) ? new TextDecoder("windows-1252").decode(b) : null;
}

/** Text formats, when the bytes decode as text: UTF-16 by BOM, UTF-8, or an older encoding, without NULs. */
export function detectText(b: Uint8Array): Detection | null {
  let text: string;
  let plain = d("text", "text/plain", "txt", "md", "csv", "log");
  if (at(b, 0, [0xff, 0xfe]) || at(b, 0, [0xfe, 0xff])) {
    text = new TextDecoder(b[0] === 0xff ? "utf-16le" : "utf-16be").decode(b.subarray(2, Math.min(b.length, 4096) & ~1));
  } else {
    const slice = b.subarray(0, 4096);
    if (slice.includes(0)) return null;
    let decoded: string | null = null;
    // A multi-byte character may be cut at the end of the slice.
    for (let cut = 0; cut <= 3 && decoded === null; cut++) {
      try {
        decoded = utf8.decode(slice.subarray(0, slice.length - cut));
      } catch {
        if (slice.length < 4096) break;
      }
    }
    if (decoded === null) {
      decoded = oldText(slice);
      if (decoded === null) return null;
      plain = { ...plain, id: "text8" };
    }
    text = decoded.replace(/^\ufeff/, "");
  }
  // Mostly control characters is binary, not text.
  if ((text.match(CONTROLS)?.length ?? 0) > text.length * 0.05) return null;
  const t = text.trimStart();
  const lower = markupStart(t).slice(0, 1000).toLowerCase();
  if (lower.startsWith("<?xml") || /^<svg[\s>]/.test(lower)) {
    if (/<svg[\s>]/.test(lower)) return d("svg", "image/svg+xml", "svg");
    return d("xml", "application/xml", "xml");
  }
  if (lower.startsWith("<!doctype html") || lower.startsWith("<html") || /^<(head|body|meta|title)[\s>]/.test(lower)) return d("html", "text/html", "html", "htm");
  if (t.startsWith("{") || t.startsWith("[")) {
    if (/^[[{]\s*("|\{|\[|\]|\}|-?\d|true|false|null)/.test(t)) return d("json", "application/json", "json");
  }
  if (lower.startsWith("begin:vcalendar")) return d("ics", "text/calendar", "ics");
  if (lower.startsWith("begin:vcard")) return d("vcf", "text/vcard", "vcf");
  if (/^-----begin [a-z0-9 ]+-----/.test(lower)) return d("pem", "application/x-pem-file", "pem", "crt", "cer", "key", "csr");
  if (t.startsWith("#!")) return d("script", "text/x-shellscript", "sh", "py", "pl", "rb");
  if (lower.startsWith("webvtt")) return d("vtt", "text/vtt", "vtt");
  return plain;
}

/** Refine a ZIP by the names inside it: Office, OpenDocument, EPUB, JAR, APK. */
export function zipSubtype(names: readonly string[], mimetype: string | null): Detection {
  if (mimetype === "application/epub+zip") return d("epub", "application/epub+zip", "epub");
  if (mimetype?.startsWith("application/vnd.oasis.opendocument.text")) return d("odt", "application/vnd.oasis.opendocument.text", "odt");
  if (mimetype?.startsWith("application/vnd.oasis.opendocument.spreadsheet")) return d("ods", "application/vnd.oasis.opendocument.spreadsheet", "ods");
  if (mimetype?.startsWith("application/vnd.oasis.opendocument.presentation")) return d("odp", "application/vnd.oasis.opendocument.presentation", "odp");
  const set = new Set(names);
  if (set.has("[Content_Types].xml")) {
    if (names.some((n) => n.startsWith("word/"))) return d("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx", "docm");
    if (names.some((n) => n.startsWith("xl/"))) return d("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx", "xlsm");
    if (names.some((n) => n.startsWith("ppt/"))) return d("pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx", "pptm");
  }
  if (set.has("AndroidManifest.xml") && set.has("classes.dex")) return d("apk", "application/vnd.android.package-archive", "apk");
  if (set.has("META-INF/MANIFEST.MF")) return d("jar", "application/java-archive", "jar", "war", "ear");
  return d("zip", "application/zip", "zip");
}

/** The stored "mimetype" file that ODF and EPUB put first, uncompressed. */
export function storedMimetype(head: Uint8Array): string | null {
  if (!at(head, 0, [0x50, 0x4b, 3, 4]) || head.length < 30) return null;
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const method = v.getUint16(8, true);
  const size = v.getUint32(18, true);
  const nameLen = v.getUint16(26, true);
  const extraLen = v.getUint16(28, true);
  if (method !== 0 || size > 200 || ascii(head, 30, nameLen) !== "mimetype") return null;
  const start = 30 + nameLen + extraLen;
  return head.length >= start + size ? ascii(head, start, size).trim() : null;
}

/** "unknown": the format isn't recognised, or many kinds of files share it and the extension is not a known one. */
export type ExtensionMatch = "match" | "mismatch" | "none" | "unknown";

/** Text is text: any extension of a text format is fine for plain text and scripts. */
const TEXT_EXTENSIONS =
  /^(txt|text|md|markdown|rst|adoc|csv|tsv|log|ini|cfg|conf|config|properties|yaml|yml|toml|js|mjs|cjs|jsx|ts|mts|cts|tsx|vue|svelte|css|scss|sass|less|html?|py|pyi|rb|rbi|pl|pm|lua|r|go|rs|java|kt|kts|swift|scala|dart|c|h|cc|cxx|cpp|hh|hpp|m|mm|cs|vb|php|sql|sh|bash|zsh|fish|bat|cmd|command|ps1|psm1|psd1|srt|sub|ass|tex|sty|bib|diff|patch|po|pot|env|gitignore|gitattributes|editorconfig|lock|cmake|mk|gradle|asm|s|eml|mbox|reg|strings|obj|mtl|stl|ply|gcode|nfo|asc)$/;
/** Formats that many other kinds of files are built on. */
const CONTAINERS = new Set(["text", "text8", "script", "xml", "html", "json", "pem", "zip", "gzip", "bzip2", "xz", "zstd", "tar", "ole", "sqlite", "bplist", "ar", "xar"]);
/** Containers whose content is text; the others never belong in a text file. */
const TEXT_CONTAINERS = new Set(["text", "text8", "script", "xml", "html", "json", "pem"]);
/** A program under any other name may be disguised, so programs have a list of their own. */
const PROGRAMS: Record<string, RegExp> = table({
  exe: /^(com|ocx|cpl|drv|efi|mui|ax|acm|tsp|pyd|node|winmd|xll)$/,
  elf: /^(ko|axf|node|run|appimage|\d+)$/,
  macho: /^(o|a|so|node|kext|\d+)$/,
});
/** Extensions of the formats told apart here that text and containers never have. */
const KNOWN =
  /^(pdf|rtf|e?ps|docx?|docm|dotx?|xlsx?|xlsm|pptx?|pptm|od[tsp]|epub|png|jpe?g|jpe|jfif|gif|webp|bmp|dib|tiff?|dng|nef|cr[23]|arw|ico|icns|psd|jxl|avif|hei[cf]|svg|exr|icc|icm|mp[34]|m4[abv]|mov|3g[p2]|wav|avi|web[ma]|mk[va]|opus|og[gva]|flac|midi?|aiff?|aac|mpe?g|vob|m2ts|flv|zip|t?gz|t?bz2|t?xz|7z|rar|zst|cab|tar|iso|deb|sqlite3?|wasm|dylib|class|exe|dll|dex|woff2?|[ot]tf|ttc|eot|glb|xml|json|ics|vcf|vtt|apk|jar|war|ear)$/;

export function extensionMatch(fileName: string, detection: Detection | null): ExtensionMatch {
  if (!detection) return "unknown";
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot === fileName.length - 1) return "none";
  const ext = fileName.slice(dot + 1).toLowerCase();
  if (detection.extensions.includes(ext)) return "match";
  const { id } = detection;
  if (["text", "text8", "script"].includes(id) && TEXT_EXTENSIONS.test(ext)) return "match";
  // A Java archive may come without its list, and programs go by many names.
  if (id === "zip" && /^(jar|war|ear)$/.test(ext)) return "match";
  if (PROGRAMS[id]?.test(ext)) return "match";
  if (CONTAINERS.has(id) && !KNOWN.test(ext) && (TEXT_CONTAINERS.has(id) || !TEXT_EXTENSIONS.test(ext))) return "unknown";
  return "mismatch";
}

export interface FileReport {
  detection: Detection | null;
  /** First 16 bytes, hex. */
  head: string;
  match: ExtensionMatch;
}

/** Read the start of a file (and a ZIP's directory) and identify it. */
export async function identify(file: File): Promise<FileReport> {
  const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  let detection = file.size === 0 ? null : detectHead(head);
  if (detection?.id === "zip") {
    try {
      const listing = await listZipBlob(file, 100_000);
      detection = zipSubtype(
        listing.items.map((i) => i.name),
        storedMimetype(head),
      );
    } catch {
      // A damaged ZIP is still a ZIP by its signature.
    }
  }
  const hex = Array.from(head.subarray(0, 16), (x) => x.toString(16).padStart(2, "0")).join(" ");
  return { detection, head: hex, match: extensionMatch(file.name, detection) };
}
