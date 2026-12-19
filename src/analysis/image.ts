import type { NImage } from "../mcap/normalize";

function rawToImageData(img: NImage): ImageData {
  const w = img.width!;
  const h = img.height!;
  const src = img.data;
  const out = new Uint8ClampedArray(w * h * 4);
  const enc = img.encoding.toLowerCase();
  const step = img.step && img.step > 0 ? img.step : Math.floor(src.length / h);
  const little = !img.bigEndian;
  const put = (i: number, r: number, g: number, b: number) => {
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = 255;
  };
  if (enc === "rgb8" || enc === "bgr8" || enc === "8uc3" || enc === "rgba8" || enc === "bgra8" || enc === "8uc4") {
    const ch = enc.includes("a") || enc === "8uc4" ? 4 : 3;
    const bgr = enc.startsWith("bgr") || enc.startsWith("8uc");
    for (let y = 0; y < h; y++) {
      let o = y * step;
      for (let x = 0; x < w; x++, o += ch) {
        if (bgr) put(y * w + x, src[o + 2]!, src[o + 1]!, src[o]!);
        else put(y * w + x, src[o]!, src[o + 1]!, src[o + 2]!);
      }
    }
  } else if (enc === "mono8" || enc === "8uc1" || enc.startsWith("bayer")) {
    const bytes = enc.endsWith("16") ? 2 : 1;
    for (let y = 0; y < h; y++) {
      const o = y * step;
      for (let x = 0; x < w; x++) {
        const v = bytes === 2 ? src[o + x * 2 + (little ? 1 : 0)]! : src[o + x]!;
        put(y * w + x, v, v, v);
      }
    }
  } else if (enc === "mono16" || enc === "16uc1" || enc === "32fc1") {
    const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
    const f32 = enc === "32fc1";
    const bytes = f32 ? 4 : 2;
    const vals = new Float32Array(w * h);
    let lo = Infinity;
    let hi = -Infinity;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = y * step + x * bytes;
        const v = f32 ? view.getFloat32(o, little) : view.getUint16(o, little);
        vals[y * w + x] = v;
        if (Number.isFinite(v) && v > 0) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    const scale = hi > lo ? 255 / (hi - lo) : 1;
    for (let i = 0; i < vals.length; i++) {
      const v = Number.isFinite(vals[i]!) ? (vals[i]! - lo) * scale : 0;
      put(i, v, v, v);
    }
  } else if (enc === "yuv422" || enc === "uyvy" || enc === "yuyv" || enc === "yuv422_yuy2") {
    const yFirst = enc === "yuyv" || enc === "yuv422_yuy2";
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x += 2) {
        const o = y * step + x * 2;
        const y0 = src[o + (yFirst ? 0 : 1)]!;
        const y1 = src[o + (yFirst ? 2 : 3)]!;
        const u = src[o + (yFirst ? 1 : 0)]! - 128;
        const v = src[o + (yFirst ? 3 : 2)]! - 128;
        const r = 1.402 * v;
        const g = -0.344 * u - 0.714 * v;
        const b = 1.772 * u;
        put(y * w + x, y0 + r, y0 + g, y0 + b);
        put(y * w + x + 1, y1 + r, y1 + g, y1 + b);
      }
    }
  } else {
    throw new Error(`unsupported image encoding "${img.encoding}"`);
  }
  return new ImageData(out, w, h);
}

function mimeOf(data: Uint8Array, format: string): string {
  if (data[0] === 0x89 && data[1] === 0x50) return "image/png";
  if (data[0] === 0xff && data[1] === 0xd8) return "image/jpeg";
  if (data[0] === 0x52 && data[8] === 0x57) return "image/webp";
  const f = format.toLowerCase();
  if (f.includes("png")) return "image/png";
  if (f.includes("webp")) return "image/webp";
  if (f.includes("avif")) return "image/avif";
  return "image/jpeg";
}

export async function decodeImage(img: NImage): Promise<ImageBitmap> {
  if (!img.compressed) return await createImageBitmap(rawToImageData(img));
  let data = img.data;
  // compressedDepth transport prefixes a 12-byte config header before the PNG.
  if (img.encoding.includes("compressedDepth") && !(data[0] === 0x89 && data[1] === 0x50)) data = data.subarray(12);
  return await createImageBitmap(new Blob([data as BlobPart], { type: mimeOf(data, img.encoding) }));
}

export const GRID_W = 8;
export const GRID_H = 6;

export interface ImageMetrics {
  width: number;
  height: number;
  /** Variance of the Laplacian on a downscaled grey image: higher is sharper. */
  sharpness: number;
  mean: number;
  /** Fraction of pixels that are crushed to black / blown out. */
  dark: number;
  bright: number;
  /** Spread between the 5th and 95th brightness percentile (0–255): low = fog, lens cap, dirt. */
  contrast: number;
  /** Mean of each colour channel. */
  rgb: [number, number, number];
  /** Per-cell local contrast (std) on a GRID_W x GRID_H grid. */
  cellStd: Float32Array;
}

let scratch: OffscreenCanvas | undefined;

export function imageMetrics(bitmap: ImageBitmap): ImageMetrics {
  const scale = Math.min(1, 480 / bitmap.width);
  const w = Math.max(8, Math.round(bitmap.width * scale));
  const h = Math.max(8, Math.round(bitmap.height * scale));
  scratch ??= new OffscreenCanvas(w, h);
  if (scratch.width !== w || scratch.height !== h) {
    scratch.width = w;
    scratch.height = h;
  }
  const ctx = scratch.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  let sum = 0;
  let dark = 0;
  let bright = 0;
  const hist = new Uint32Array(256);
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (let i = 0; i < g.length; i++) {
    const v = 0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!;
    sr += rgba[i * 4]!;
    sg += rgba[i * 4 + 1]!;
    sb += rgba[i * 4 + 2]!;
    hist[Math.min(255, Math.round(v))]!++;
    g[i] = v;
    sum += v;
    if (v < 8) dark++;
    else if (v > 247) bright++;
  }
  let ls = 0;
  let ls2 = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const l = g[i - 1]! + g[i + 1]! + g[i - w]! + g[i + w]! - 4 * g[i]!;
      ls += l;
      ls2 += l * l;
      n++;
    }
  }
  const cellStd = new Float32Array(GRID_W * GRID_H);
  for (let cy = 0; cy < GRID_H; cy++) {
    for (let cx = 0; cx < GRID_W; cx++) {
      const x0 = Math.floor((cx * w) / GRID_W);
      const x1 = Math.floor(((cx + 1) * w) / GRID_W);
      const y0 = Math.floor((cy * h) / GRID_H);
      const y1 = Math.floor(((cy + 1) * h) / GRID_H);
      let s = 0;
      let s2 = 0;
      let c = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const v = g[y * w + x]!;
          s += v;
          s2 += v * v;
          c++;
        }
      }
      cellStd[cy * GRID_W + cx] = c > 0 ? Math.sqrt(Math.max(0, s2 / c - (s / c) ** 2)) : 0;
    }
  }
  const pct = (f: number) => {
    let c = 0;
    for (let v = 0; v < 256; v++) {
      c += hist[v]!;
      if (c >= f * g.length) return v;
    }
    return 255;
  };
  return {
    contrast: pct(0.95) - pct(0.05),
    rgb: [sr / g.length, sg / g.length, sb / g.length],
    width: bitmap.width,
    height: bitmap.height,
    sharpness: n > 0 ? ls2 / n - (ls / n) ** 2 : 0,
    mean: sum / g.length,
    dark: dark / g.length,
    bright: bright / g.length,
    cellStd,
  };
}

/** Cheap content hash over a strided sample of the bytes, to spot repeated frames. */
export function sampleHash(data: Uint8Array, start = 0): number {
  let h = 0x811c9dc5 ^ data.length;
  const n = data.length - start;
  const stride = Math.max(1, Math.floor(n / 4096));
  for (let i = start; i < data.length; i += stride) {
    h ^= data[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
