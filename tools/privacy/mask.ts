/**
 * Masking email addresses and phone numbers in free text. Detection is a
 * careful heuristic, not a guarantee: the tools say so and show the count.
 */

export interface EmailMaskOptions {
  /** Characters of the local part (before @) to keep, 0–3. */
  keepStart: number;
  /** Keep the whole domain, only the last label (TLD) or none of it. */
  domain: "full" | "tld" | "none";
  maskChar: string;
  /** Always write three mask characters, so the length is hidden too. */
  fixedLength: boolean;
}

export const DEFAULT_EMAIL_OPTIONS: EmailMaskOptions = { keepStart: 1, domain: "full", maskChar: "*", fixedLength: false };

const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:xn--[\p{L}\p{N}-]+|\p{L}{2,})/giu;

function hide(part: string, keep: number, o: { maskChar: string; fixedLength: boolean }): string {
  const chars = Array.from(part);
  const k = Math.min(keep, Math.max(0, chars.length - 1));
  const rest = chars.length - k;
  return chars.slice(0, k).join("") + o.maskChar.repeat(o.fixedLength ? 3 : rest);
}

export function maskEmail(email: string, o: EmailMaskOptions): string {
  const at = email.lastIndexOf("@");
  const local = hide(email.slice(0, at), o.keepStart, o);
  const labels = email.slice(at + 1).split(".");
  const domain = labels.map((label, i) => (o.domain === "full" || (o.domain === "tld" && i === labels.length - 1) ? label : hide(label, 0, o))).join(".");
  return `${local}@${domain}`;
}

export function findEmails(text: string): { index: number; value: string }[] {
  return Array.from(text.matchAll(EMAIL), (m) => ({ index: m.index, value: m[0] }));
}

export function maskEmails(text: string, o: EmailMaskOptions): { text: string; count: number } {
  let count = 0;
  const out = text.replace(EMAIL, (m) => {
    count++;
    return maskEmail(m, o);
  });
  return { text: out, count };
}

// ------------------------------------------------------------------ phones

export interface PhoneMaskOptions {
  /** Digits to keep at the end, 0–4. */
  keepLast: number;
  /** Keep the international calling code after "+" or "00". */
  keepCountryCode: boolean;
  maskChar: string;
}

export const DEFAULT_PHONE_OPTIONS: PhoneMaskOptions = { keepLast: 2, keepCountryCode: true, maskChar: "*" };

/**
 * A run of digits with spaces (also non-breaking or two of them), dots, hyphens,
 * dashes, slashes or bracketed groups between them, optionally starting with "+"
 * or "00". A comma ends it: in a CSV file the next value follows.
 */
const PHONE = /(?<![\p{L}\p{N}_+]|\d[.\/-])(?:\+|00)?(?:\(\d{1,5}\)(?:[ \u00a0\u202f]{1,2}|[.\/\u2010-\u2013-])?)?\d(?:(?:[ \u00a0\u202f]{1,2}|[.\/\u2010-\u2013-])?(?:\(\d{1,5}\)|\d)){5,}(?![\p{L}\p{N}_]|[.\/-]\d)/gu;

// ITU-T E.164 calling codes are prefix-free: 1 and 7 have one digit, these
// have two, and every other code has three.
const TWO_DIGIT_CODES = new Set([
  20, 27, 30, 31, 32, 33, 34, 36, 39, 40, 41, 43, 44, 45, 46, 47, 48, 49, 51, 52, 53, 54, 55, 56, 57, 58, 60, 61, 62, 63, 64, 65, 66, 81, 82, 84, 86, 90, 91, 92, 93, 94, 95, 98,
]);

export function callingCodeLength(digits: string): number {
  if (digits[0] === "1" || digits[0] === "7") return 1;
  return TWO_DIGIT_CODES.has(Number(digits.slice(0, 2))) ? 2 : 3;
}

/** A date, also with the hour of the time after it, or two years ("2010-2024"). */
const DATE = /^(?:(?:\d{4}[-.\/]\d{1,2}[-.\/]\d{1,2}|\d{1,2}[-.\/]\d{1,2}[-.\/]\d{2,4})(?:\s\d{1,2})?|(?:1[89]|20)\d\d[-\u2013\/](?:1[89]|20)\d\d)$/;
/** "1 234 567" in front of ",89": an amount. Three digits first ("612 345 678") may be a phone number. */
const AMOUNT = /^\d{1,2}(?:[ \u00a0\u202f.]\d{3}){2,}$/;

const digitCount = (s: string) => s.replace(/\D/g, "").length;

/** Takes a run apart at the given places: where a number is complete, or a new one clearly starts. */
function cut(run: string, places: RegExp): string[] {
  const out: string[] = [];
  let cur = "";
  let digits = 0;
  let full = 0;
  for (const part of run.split(places)) {
    if (cur && (digits === full || (digits >= 7 && (/^(?:0\d{2}|\()/.test(part) || digitCount(part) >= 7)))) {
      out.push(cur);
      cur = "";
      digits = 0;
    }
    if (!cur) {
      const plus = /^(?:\+|00)/.exec(part)?.[0];
      full = plus ? plus.length - 1 + (plus === "00" ? 1 : 0) + callingCodeLength(part.slice(plus.length).replace(/\D/g, "")) + 10 : /^(?:\(?0|8\D)/.test(part) ? 11 : 10;
    }
    cur += part;
    digits += digitCount(part);
  }
  // A few digits left over may belong to the number before them, and are hidden with it.
  if (out.length && digits < 7 && isLikelyPhone(out[out.length - 1]!.trimEnd())) out[out.length - 1] += cur;
  else out.push(cur);
  return out;
}

/**
 * Numbers that stand side by side, with a space, a slash or a dash between them, are taken apart: first at spaces, then, if
 * that isn't enough, at any separator.
 */
export function apart(run: string): string[] {
  if (digitCount(run) <= 15) return [run];
  return cut(run, /(?<=[ \u00a0\u202f])(?=[\d(])/u).flatMap((p) => (digitCount(p) > 15 ? cut(p, /(?<=[ \u00a0\u202f.\/\u2010-\u2013-])(?=[\d(])/u) : [p]));
}

/** Every likely phone number in the text, with what `change` makes of it. */
function replacePhones(text: string, change: (phone: string) => string): string {
  return text.replace(PHONE, (m: string, at: number) => {
    if (AMOUNT.test(m) && /^,\d{2}(?!\d)/.test(text.slice(at + m.length, at + m.length + 4))) return m;
    return apart(m)
      .map((p) => {
        const phone = p.replace(/[\s.\/\u2010-\u2013-]+$/, "");
        // Too long for one number and not to be taken apart: rather hidden than left readable. One run of digits is an ID.
        const long = digitCount(phone) > 15 && /\D/.test(phone);
        return long || isLikelyPhone(phone) ? change(phone) + p.slice(phone.length) : p;
      })
      .join("");
  });
}
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** Whether a regex candidate looks like a phone number rather than a date, an IP, a decimal or an ID. */
export function isLikelyPhone(candidate: string): boolean {
  const digits = candidate.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return false;
  if (DATE.test(candidate) || IPV4.test(candidate)) return false;
  const international = /^(?:\+|00)/.test(candidate);
  const separators = candidate.replace(/^\+/, "").replace(/\d/g, "");
  if (!international && /^\.$/.test(separators)) return false; // 3.14159265
  if (!international && digits.length === 13 && /^97[89]/.test(digits)) return false; // ISBN-13
  // A bare run of digits is a phone number only when it is long enough to be one with an area code.
  return international || separators.length > 0 || digits.length >= 10;
}

export function maskPhone(phone: string, o: PhoneMaskOptions): string {
  // "+" or "00" stays as it is; the digits after it are counted from 1.
  const prefix = /^(?:\+|00)/.exec(phone)?.[0] ?? "";
  const rest = phone.slice(prefix.length);
  const total = rest.replace(/\D/g, "").length;
  const keepFront = prefix && o.keepCountryCode ? callingCodeLength(rest.replace(/\D/g, "")) : 0;
  // At least one digit is always hidden.
  const keepBack = Math.max(0, Math.min(o.keepLast, total - keepFront - 1));
  let n = 0;
  return (
    prefix +
    rest.replace(/\d/g, (d) => {
      n++;
      return n <= keepFront || n > total - keepBack ? d : o.maskChar;
    })
  );
}

export function maskPhones(text: string, o: PhoneMaskOptions): { text: string; count: number } {
  let count = 0;
  const out = replacePhones(text, (m) => {
    count++;
    return maskPhone(m, o);
  });
  return { text: out, count };
}

export function findPhones(text: string): string[] {
  const found: string[] = [];
  replacePhones(text, (m) => {
    found.push(m);
    return m;
  });
  return found;
}
