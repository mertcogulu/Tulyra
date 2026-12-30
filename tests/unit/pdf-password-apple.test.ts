import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { appleDiffers } from "@/tools/pdf/crypt/password-forms";
import { ALL_PERMISSIONS, protectPdf } from "@/tools/pdf/crypt/protect";
import { unlockPdf } from "@/tools/pdf/crypt/unlock";
import { readPdfWithPdfJs } from "../helpers/pdfjs";

const source = () => new Uint8Array(readFileSync("tests/fixtures/text-3-pages.pdf"));
const PASSWORD = "şifreğ".normalize("NFC");
/** What Apple's PDFKit makes of it. */
const APPLE = PASSWORD.normalize("NFKD");

describe("PDF passwords with letters Apple's readers take apart", () => {
  it("knows which passwords differ", () => {
    for (const pw of ["şifreğ", "é", "İ", "й"]) expect(appleDiffers(pw)).toBe(true);
    for (const pw of ["gizli", "ı", "你", "€", "ﬁ", "пароль"]) expect(appleDiffers(pw)).toBe(false);
  });

  it("writes files that open with either form, and with no other password", async () => {
    expect(APPLE).not.toBe(PASSWORD);
    const locked = await protectPdf(source(), { userPassword: PASSWORD, permissions: ALL_PERMISSIONS });
    for (const pw of [PASSWORD, APPLE]) {
      expect((await readPdfWithPdfJs(locked.slice(), pw)).pageTexts).toHaveLength(3);
      // The second password matched: the standard's form is only in the first, so the second is Apple's.
      expect(await unlockPdf(locked.slice(), pw)).toMatchObject({ kind: "unlocked", owner: true, pages: 3 });
    }
    const plain = await protectPdf(source(), { userPassword: "gizli", permissions: ALL_PERMISSIONS });
    expect(await unlockPdf(plain, "gizli")).toMatchObject({ kind: "unlocked", owner: false });
    await expect(readPdfWithPdfJs(locked.slice(), "sifreg")).rejects.toThrow(/password/i);
    expect(await unlockPdf(locked.slice(), "sifreg")).toEqual({ kind: "wrong_password" });
  });

  it("doesn't lift restrictions with the open password", async () => {
    const locked = await protectPdf(source(), { userPassword: PASSWORD, ownerPassword: "owner", permissions: { print: true, copy: false, edit: false } });
    for (const pw of [PASSWORD, APPLE]) expect(await unlockPdf(locked.slice(), pw)).toEqual({ kind: "needs_owner" });
    expect(await unlockPdf(locked.slice(), "owner")).toMatchObject({ kind: "unlocked", owner: true });
  });
});
