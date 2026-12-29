/** Addresses for showing pictures' bytes, one for each file, until the editor closes. Own code. */
import { pictureFormat } from "../pptx";

const urls = new Map<Uint8Array, string>();

export function pictureUrl(bytes: Uint8Array): string {
  let url = urls.get(bytes);
  if (!url) {
    const kind = { png: "png", jpg: "jpeg", gif: "gif" }[pictureFormat(bytes) ?? "png"];
    url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: `image/${kind}` }));
    urls.set(bytes, url);
  }
  return url;
}

export function forgetPictures(): void {
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
}
