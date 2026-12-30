/**
 * What a QR code's text is: a link, a Wi-Fi network, an email, a phone number, a text message, a
 * place, a contact card or an event, read from the formats phone cameras understand (the same ones
 * the generators write). Anything else is plain text.
 */

export type QrContent =
  | { kind: "url"; url: string }
  | { kind: "wifi"; ssid: string; password: string; security: string; hidden: boolean }
  | { kind: "email"; to: string; subject: string; body: string }
  | { kind: "phone"; number: string }
  | { kind: "sms"; number: string; message: string }
  | { kind: "geo"; lat: number; lon: number }
  | { kind: "vcard"; name: string; org: string; phones: string[]; emails: string[] }
  | { kind: "event"; summary: string; start: string; end: string; location: string }
  | { kind: "text" };

/** Splits on unescaped `sep`, dropping the backslashes of escapes. */
function splitEscaped(s: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "\\" && i + 1 < s.length) cur += s[++i];
    else if (c === sep) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/** MECARD-style fields (KEY:value;KEY:value;;) with backslash escapes. */
function fields(body: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  // Split on unescaped ";" but keep escapes inside values for the second pass.
  const parts: string[] = [];
  let cur = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === "\\" && i + 1 < body.length) {
      cur += c + body[++i];
    } else if (c === ";") {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  parts.push(cur);
  for (const p of parts) {
    let colon = -1;
    for (let i = 0; i < p.length && colon < 0; i++) {
      if (p[i] === "\\") i++;
      else if (p[i] === ":") colon = i;
    }
    if (colon <= 0) continue;
    const key = p.slice(0, colon).toUpperCase();
    map.set(key, [...(map.get(key) ?? []), splitEscaped(p.slice(colon + 1), "\u0000").join("")]);
  }
  return map;
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** An address and its fields, as in "mailto:a@b.com?subject=Hi". Unlike in web forms, a "+" is a plus sign (RFC 6068). */
function addressAndFields(s: string): { address: string; field: (name: string) => string } {
  const q = s.indexOf("?");
  const pairs = q < 0 ? [] : s.slice(q + 1).split("&").map((p) => [p.split("=")[0]!.toLowerCase(), p.slice(p.indexOf("=") + 1)]);
  return { address: decode(q < 0 ? s : s.slice(0, q)), field: (name) => decode(pairs.find(([k]) => k === name)?.[1] ?? "") };
}

/** vCard and iCalendar text escapes: \n, \, \; and \\. */
const unescapeText = (s: string) => s.replace(/\\([nN,;\\])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c));

/** A structured value's parts (split on unescaped semicolons), each unescaped. */
function components(raw: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\\" && i + 1 < raw.length) cur += raw[i] + raw[++i];
    else if (raw[i] === ";") {
      out.push(unescapeText(cur));
      cur = "";
    } else cur += raw[i];
  }
  out.push(unescapeText(cur));
  return out;
}

/** vCard and iCalendar lines: unfolded, with the property name and the raw (escaped) value. */
function contentLines(text: string): { name: string; value: string }[] {
  return text
    .replace(/\r?\n[ \t]/g, "")
    .split(/\r?\n/)
    .map((line) => {
      const colon = line.indexOf(":");
      if (colon < 0) return null;
      const name = line.slice(0, colon).split(";")[0]!.replace(/^[\w-]+\./, "").toUpperCase(); // without the group of "item1.TEL"
      return { name, value: line.slice(colon + 1) };
    })
    .filter((l): l is { name: string; value: string } => !!l);
}

/** 20260501T140000Z → 2026-05-01 14:00 UTC; dates alone → 2026-05-01. */
export function icsDate(v: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(v.trim());
  if (!m) return v.trim();
  return `${m[1]}-${m[2]}-${m[3]}${m[4] ? ` ${m[4]}:${m[5]}${m[7] ? " UTC" : ""}` : ""}`;
}

export function classify(text: string): QrContent {
  const t = text.trim();
  if (/^https?:\/\/\S+$/i.test(t)) return { kind: "url", url: t };
  if (/^WIFI:/i.test(t)) {
    const f = fields(t.slice(5));
    return { kind: "wifi", ssid: f.get("S")?.[0] ?? "", password: f.get("P")?.[0] ?? "", security: f.get("T")?.[0] || "nopass", hidden: /^true$/i.test(f.get("H")?.[0] ?? "") };
  }
  if (/^mailto:/i.test(t)) {
    const { address, field } = addressAndFields(t.slice(7));
    return { kind: "email", to: address, subject: field("subject"), body: field("body") };
  }
  if (/^MATMSG:/i.test(t)) {
    const f = fields(t.slice(7));
    return { kind: "email", to: f.get("TO")?.[0] ?? "", subject: f.get("SUB")?.[0] ?? "", body: f.get("BODY")?.[0] ?? "" };
  }
  if (/^tel:/i.test(t)) return { kind: "phone", number: decode(t.slice(4)) };
  if (/^SMSTO:/i.test(t)) {
    const rest = t.slice(6);
    const colon = rest.indexOf(":");
    return { kind: "sms", number: colon < 0 ? rest : rest.slice(0, colon), message: colon < 0 ? "" : rest.slice(colon + 1) };
  }
  if (/^sms:/i.test(t)) {
    const { address, field } = addressAndFields(t.slice(4));
    return { kind: "sms", number: address, message: field("body") };
  }
  const geo = /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i.exec(t);
  if (geo) {
    const lat = Number(geo[1]);
    const lon = Number(geo[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { kind: "geo", lat, lon };
  }
  if (/^BEGIN:VCARD/i.test(t)) {
    const lines = contentLines(t);
    const raw = (n: string) => lines.filter((l) => l.name === n).map((l) => l.value.trim());
    const get = (n: string) => raw(n).map(unescapeText);
    const n = components(raw("N")[0] ?? "");
    const name = get("FN")[0] || [n[1], n[0]].filter(Boolean).join(" ");
    return { kind: "vcard", name, org: components(raw("ORG")[0] ?? "").filter(Boolean).join(", "), phones: get("TEL"), emails: get("EMAIL") };
  }
  if (/^MECARD:/i.test(t)) {
    const f = fields(t.slice(7));
    const n = (f.get("N")?.[0] ?? "").split(",");
    return { kind: "vcard", name: [n[1], n[0]].filter(Boolean).join(" "), org: f.get("ORG")?.[0] ?? "", phones: f.get("TEL") ?? [], emails: f.get("EMAIL") ?? [] };
  }
  if (/^BEGIN:(VCALENDAR|VEVENT)/i.test(t)) {
    const lines = contentLines(t);
    const get = (n: string) => unescapeText(lines.find((l) => l.name === n)?.value.trim() ?? "");
    return { kind: "event", summary: get("SUMMARY"), start: icsDate(get("DTSTART")), end: icsDate(get("DTEND")), location: get("LOCATION") };
  }
  return { kind: "text" };
}

/**
 * The calendar file of an event code. Codes hold as little as they can, but in a file every event needs a UID and a DTSTAMP
 * (RFC 5545, 3.6.1), so events without them get these.
 */
export function eventFile(text: string, uid: string, stamp: Date): string {
  const t = text.trim();
  const lines = (/^BEGIN:VCALENDAR/i.test(t) ? t : `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Tulyra//QR code reader//EN\n${t}\nEND:VCALENDAR`).split(/\r\n|\r|\n/);
  const out: string[] = [];
  let start = -1;
  let inner = 0;
  let has = new Set<string>();
  let events = 0;
  for (const line of lines) {
    const name = /^[A-Za-z-]+/.exec(line)?.[0].toUpperCase();
    if (start < 0 && /^BEGIN:VEVENT\s*$/i.test(line)) {
      out.push(line);
      start = out.length;
      has = new Set();
      continue;
    }
    if (start >= 0) {
      if (!inner && /^END:VEVENT\s*$/i.test(line)) {
        events++;
        const add: string[] = [];
        if (!has.has("UID")) add.push(`UID:${uid}${events > 1 ? `-${events}` : ""}`);
        if (!has.has("DTSTAMP")) add.push(`DTSTAMP:${stamp.toISOString().replace(/[-:]|\.\d+/g, "")}`);
        out.splice(start, 0, ...add);
        start = -1;
      } else if (name === "BEGIN") inner++;
      else if (name === "END") inner = Math.max(0, inner - 1);
      else if (!inner && name) has.add(name);
    }
    out.push(line);
  }
  return out.join("\r\n") + "\r\n";
}
