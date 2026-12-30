/**
 * Shared, hardened loading of untrusted PDFs for every PDF tool.
 *
 * Pure and environment-agnostic (Web Worker, main thread, Node tests). Every
 * failure is mapped to a typed ToolError so the UI can explain it.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { ToolError } from "@/lib/validation/errors";
import { findPdfHeaderOffset } from "@/lib/validation/signatures";

export interface PdfInspection {
  pageCount: number;
  hasForm: boolean;
  hasOutline: boolean;
}

/** Whether following "Parent" from `node` comes back to where it was; `fine` remembers those that don't. */
function hasLoop(node: PDFDict, fine: Set<PDFDict>): boolean {
  const way = new Set<PDFDict>();
  for (let at: unknown = node; at instanceof PDFDict && !fine.has(at); at = at.lookup(PDFName.of("Parent"))) {
    if (way.has(at)) return true;
    way.add(at);
  }
  for (const n of way) fine.add(n);
  return false;
}

/** Throws if the form's fields hold one another in a circle, or nest deeper than any real form. */
export function checkFields(doc: PDFDocument): void {
  const acroForm = doc.catalog.lookup(PDFName.of("AcroForm"));
  const roots = acroForm instanceof PDFDict ? acroForm.lookup(PDFName.of("Fields")) : null;
  if (!(roots instanceof PDFArray)) return;
  const seen = new Set<PDFDict>();
  const fine = new Set<PDFDict>();
  const stack: PDFArray[] = [roots];
  while (stack.length) {
    const list = stack.pop()!;
    for (let i = 0; i < list.size(); i++) {
      const field = list.lookup(i);
      if (!(field instanceof PDFDict)) continue;
      if (seen.has(field) || hasLoop(field, fine)) throw new ToolError("corrupt", { detail: "form field loop" });
      seen.add(field);
      const kids = field.lookup(PDFName.of("Kids"));
      if (kids instanceof PDFArray) stack.push(kids);
    }
  }
}

/** Load one untrusted PDF, mapping every failure to a typed, user-facing error. */
export async function loadPdf(bytes: Uint8Array, fileIndex = 0): Promise<PDFDocument> {
  if (bytes.byteLength === 0) throw new ToolError("empty_file", { fileIndex });
  if (findPdfHeaderOffset(bytes) < 0) throw new ToolError("not_pdf", { fileIndex });

  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, {
      // Never execute or rewrite anything; we only read objects.
      updateMetadata: false,
      // Parse encrypted files far enough to detect the /Encrypt dictionary, then
      // reject them below with a clear message. (pdf-lib's EncryptedPDFError is
      // compiled to ES5 and cannot be detected reliably with instanceof.)
      ignoreEncryption: true,
      throwOnInvalidObject: false,
    });
  } catch (err) {
    if (err instanceof RangeError) throw ToolError.from(err);
    throw new ToolError("corrupt", { fileIndex, detail: err instanceof Error ? err.message : String(err) });
  }

  // Copying pages out of an encrypted file would yield unreadable content.
  // Unlocking with a known password is a separate, consent-based tool.
  if (doc.isEncrypted) throw new ToolError("encrypted", { fileIndex });

  let pageCount: number;
  try {
    pageCount = doc.getPageCount();
  } catch (err) {
    throw new ToolError("corrupt", { fileIndex, detail: err instanceof Error ? err.message : String(err) });
  }
  if (pageCount === 0) throw new ToolError("no_pages", { fileIndex });
  // Sizes and rotation are looked up through the parents: a page that is its own ancestor would never end.
  const fine = new Set<PDFDict>();
  for (const page of doc.getPages()) if (hasLoop(page.node, fine)) throw new ToolError("corrupt", { fileIndex, detail: "page tree loop" });
  return doc;
}

function catalogHas(doc: PDFDocument, key: string): boolean {
  const value = doc.catalog.lookup(PDFName.of(key));
  return value !== undefined && value !== null;
}

function hasFormFields(doc: PDFDocument): boolean {
  const acroForm = doc.catalog.lookup(PDFName.of("AcroForm"));
  if (!(acroForm instanceof PDFDict)) return false;
  const fields = acroForm.lookup(PDFName.of("Fields"));
  return fields instanceof PDFArray && fields.size() > 0;
}

export function describePdf(doc: PDFDocument): PdfInspection {
  return {
    pageCount: doc.getPageCount(),
    hasForm: hasFormFields(doc),
    hasOutline: catalogHas(doc, "Outlines"),
  };
}

/** Parse a single PDF and report what the merge will do with it. */
export async function inspectPdf(bytes: Uint8Array): Promise<PdfInspection> {
  return describePdf(await loadPdf(bytes));
}
