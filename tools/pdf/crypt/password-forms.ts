/**
 * AES-256 PDFs hold their password's composed form (NFKC, as SASLprep in the PDF standard asks). Apple's PDFKit (Preview, Safari, Mail)
 * looks for the decomposed one (NFKD), so it refuses the right password when that has letters such as "ş" or "é".
 */
export const standardForm = (password: string) => password.normalize("NFKC");
export const appleForm = (password: string) => password.normalize("NFKD");
/** Whether Apple's readers look for something else than the standard says. */
export const appleDiffers = (password: string) => standardForm(password) !== appleForm(password);
