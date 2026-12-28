export const ICON_IMAGE_SIZE = 128;
export const ICON_IMAGE_ACCEPT = "image/png,image/jpeg,image/webp,image/svg+xml";

const ACCEPTED_TYPES: ReadonlySet<string> = new Set(ICON_IMAGE_ACCEPT.split(","));
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;

export interface IconImage {
  /** Square WebP, or PNG in browsers that cannot encode WebP. */
  dataUrl: string;
  sourceWidth: number;
  sourceHeight: number;
}

/**
 * Center-crops an image to a small square. SVGs are only ever stored as pixels, so their
 * markup never reaches the server or another client. Rejects with a message fit to show.
 */
export async function createIconImage(file: File): Promise<IconImage> {
  if (!ACCEPTED_TYPES.has(file.type)) {
    throw new Error("That file is not supported. Choose a PNG, JPEG, WebP or SVG image.");
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error("That image is over 20 MB. Choose a smaller one.");
  }

  const url = URL.createObjectURL(file.type === "image/svg+xml" ? await sizeSvg(file) : file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { naturalWidth, naturalHeight } = image;
    const side = Math.min(naturalWidth, naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = ICON_IMAGE_SIZE;
    canvas.height = ICON_IMAGE_SIZE;
    const context = canvas.getContext("2d");
    if (!context || side === 0) throw new Error("Nothing to draw");
    context.imageSmoothingQuality = "high";
    context.drawImage(
      image,
      (naturalWidth - side) / 2,
      (naturalHeight - side) / 2,
      side,
      side,
      0,
      0,
      ICON_IMAGE_SIZE,
      ICON_IMAGE_SIZE,
    );
    return {
      // Browsers without a WebP encoder return a PNG here.
      dataUrl: canvas.toDataURL("image/webp", 0.92),
      sourceWidth: naturalWidth,
      sourceHeight: naturalHeight,
    };
  } catch {
    throw new Error("That image could not be read. It may be damaged; try another file.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Browsers disagree on the size of an SVG that only has a viewBox, so spell it out. */
async function sizeSvg(file: File): Promise<Blob> {
  const doc = new DOMParser().parseFromString(await file.text(), file.type as DOMParserSupportedType);
  const [, , width, height] = (doc.documentElement.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/u)
    .map(Number);
  if (!width || !height || !(width > 0) || !(height > 0)) return file;
  doc.documentElement.setAttribute("width", String(width));
  doc.documentElement.setAttribute("height", String(height));
  return new Blob([new XMLSerializer().serializeToString(doc)], { type: file.type });
}

/** Decoded size of a base64 data URL. */
export function dataUrlBytes(url: string): number {
  const base64 = url.length - url.indexOf(",") - 1;
  const padding = url.endsWith("==") ? 2 : url.endsWith("=") ? 1 : 0;
  return (base64 * 3) / 4 - padding;
}
