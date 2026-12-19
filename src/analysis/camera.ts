import type { NCamInfo } from "../mcap/normalize";

export interface Projector {
  width: number;
  height: number;
  /** Project a point in the optical frame (z forward) to pixels; false when behind the camera. */
  project(x: number, y: number, z: number, out: [number, number]): boolean;
  description: string;
}

export function makeProjector(ci: NCamInfo, rectified: boolean): Projector | undefined {
  const D = ci.D;
  const hasD = D.some((d) => d !== 0);
  const useP = (rectified || !(ci.K[0]! > 0)) && ci.P[0]! > 0;
  const fx = useP ? ci.P[0]! : ci.K[0]!;
  const fy = useP ? ci.P[5]! : ci.K[4]!;
  const cx = useP ? ci.P[2]! : ci.K[2]!;
  const cy = useP ? ci.P[6]! : ci.K[5]!;
  if (!(fx > 0) || !(fy > 0)) return undefined;
  const model = ci.model.toLowerCase();
  const fisheye = /equidistant|fisheye|kannala/.test(model);
  const distort = hasD && !useP;
  const [k1 = 0, k2 = 0, p1 = 0, p2 = 0, k3 = 0, k4 = 0, k5 = 0, k6 = 0] = D;
  return {
    width: ci.width,
    height: ci.height,
    description: `${useP ? "P matrix (rectified)" : "K matrix"}${distort ? ` + ${ci.model || "plumb_bob"} distortion` : ", no distortion"}`,
    project(x, y, z, out) {
      if (z <= 0.05) return false;
      let a = x / z;
      let b = y / z;
      if (distort) {
        const r2 = a * a + b * b;
        if (fisheye) {
          const r = Math.sqrt(r2);
          if (r > 1e-9) {
            const th = Math.atan(r);
            const th2 = th * th;
            // equidistant: D = k1..k4
            const s = (th * (1 + th2 * (D[0]! + th2 * ((D[1] ?? 0) + th2 * ((D[2] ?? 0) + th2 * (D[3] ?? 0)))))) / r;
            a *= s;
            b *= s;
          }
        } else {
          if (r2 > 9) return false; // far outside the calibrated field of view
          const radial = (1 + r2 * (k1 + r2 * (k2 + r2 * k3))) / (1 + r2 * (k4 + r2 * (k5 + r2 * k6)));
          const a2 = a * radial + 2 * p1 * a * b + p2 * (r2 + 2 * a * a);
          const b2 = b * radial + p1 * (r2 + 2 * b * b) + 2 * p2 * a * b;
          a = a2;
          b = b2;
        }
      }
      out[0] = fx * a + cx;
      out[1] = fy * b + cy;
      return true;
    },
  };
}

/** Blue (near) to red (far). */
export function depthColor(f: number): [number, number, number] {
  const h = (1 - Math.max(0, Math.min(1, f))) * 0.7;
  const i = Math.floor(h * 6);
  const frac = h * 6 - i;
  const q = 1 - frac;
  switch (i % 6) {
    case 0:
      return [255, frac * 255, 0];
    case 1:
      return [q * 255, 255, 0];
    case 2:
      return [0, 255, frac * 255];
    case 3:
      return [0, q * 255, 255];
    case 4:
      return [frac * 255, 0, 255];
    default:
      return [255, 0, q * 255];
  }
}
