/** Size of a PNG or JPEG, read from its header. */
export interface Picture {
  data: Uint8Array;
  ext: "png" | "jpeg";
  width: number;
  height: number;
}

export function readPicture(data: Uint8Array): Picture {
  const b = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) {
    const width = b.readUInt32BE(16), height = b.readUInt32BE(20);
    if (width && height) return { data, ext: "png", width, height };
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) break;
      const marker = b[i + 1]!;
      // Start-of-frame markers carry the size; C4, C8 and CC are other tables.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = b.readUInt16BE(i + 5), width = b.readUInt16BE(i + 7);
        if (width && height) return { data, ext: "jpeg", width, height };
      }
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  throw new Error("Only PNG and JPEG pictures can be put into a document.");
}

/** Fits a picture into a box (same units for the box and the result), never enlarging past `perPixel`. */
export function fit(p: { width: number; height: number }, maxWidth: number, maxHeight: number, perPixel: number): { cx: number; cy: number } {
  const scale = Math.min(perPixel, maxWidth / p.width, maxHeight / p.height);
  return { cx: Math.round(p.width * scale), cy: Math.round(p.height * scale) };
}
