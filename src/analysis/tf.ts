import { Matrix4, Quaternion, Vector3 } from "three";

interface Edge {
  parent: string;
  isStatic: boolean;
  t: number[];
  /** 7 numbers per sample: tx ty tz qx qy qz qw */
  v: number[];
  parentChanges: number;
}

const _p = new Vector3();
const _q = new Quaternion();
const _q2 = new Quaternion();
const _s = new Vector3(1, 1, 1);

export class TfBuffer {
  edges = new Map<string, Edge>();
  badQuaternions = new Map<string, number>();

  add(parent: string, child: string, t: number, tr: number[], q: number[], isStatic: boolean): void {
    if (child === "" || child === parent) return;
    const norm = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!);
    if (Math.abs(norm - 1) > 1e-3) this.badQuaternions.set(child, (this.badQuaternions.get(child) ?? 0) + 1);
    let e = this.edges.get(child);
    if (!e) this.edges.set(child, (e = { parent, isStatic, t: [], v: [], parentChanges: 0 }));
    if (e.parent !== parent) {
      e.parentChanges++;
      e.parent = parent;
    }
    if (isStatic) {
      // A static transform replaces the previous one.
      e.t = [t];
      e.v = [tr[0]!, tr[1]!, tr[2]!, q[0]!, q[1]!, q[2]!, q[3]!];
      return;
    }
    if (e.t.length > 0 && t < e.t[e.t.length - 1]!) return; // keep samples sorted
    e.t.push(t);
    e.v.push(tr[0]!, tr[1]!, tr[2]!, q[0]!, q[1]!, q[2]!, q[3]!);
  }

  frames(): string[] {
    const set = new Set<string>();
    for (const [child, e] of this.edges) {
      set.add(child);
      set.add(e.parent);
    }
    return [...set].sort();
  }

  parentOf(frame: string): string | undefined {
    return this.edges.get(frame)?.parent;
  }

  childrenOf(frame: string): string[] {
    const out: string[] = [];
    for (const [child, e] of this.edges) if (e.parent === frame) out.push(child);
    return out.sort();
  }

  roots(): string[] {
    return this.frames().filter((f) => !this.edges.has(f));
  }

  rootOf(frame: string): string {
    let f = frame;
    for (let i = 0; i < 100; i++) {
      const p = this.parentOf(f);
      if (p == undefined) return f;
      f = p;
    }
    return f;
  }

  has(frame: string): boolean {
    return this.edges.has(frame) || [...this.edges.values()].some((e) => e.parent === frame);
  }

  /** True when the edge above `frame` never changes during the recording. */
  isConstant(frame: string): boolean {
    const e = this.edges.get(frame);
    if (!e) return true;
    if (e.isStatic || e.t.length <= 1) return true;
    for (let i = 7; i < e.v.length; i++) if (Math.abs(e.v[i]! - e.v[i % 7]!) > 1e-9) return false;
    return true;
  }

  /** Transform of `frame` in its parent at time t (interpolated). */
  local(frame: string, t: number, out: Matrix4): boolean {
    const e = this.edges.get(frame);
    if (!e || e.t.length === 0) return false;
    const n = e.t.length;
    let i = 0;
    if (n > 1 && !e.isStatic) {
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (e.t[mid]! <= t) lo = mid;
        else hi = mid - 1;
      }
      i = lo;
    } else {
      i = n - 1;
    }
    const o = i * 7;
    _p.set(e.v[o]!, e.v[o + 1]!, e.v[o + 2]!);
    _q.set(e.v[o + 3]!, e.v[o + 4]!, e.v[o + 5]!, e.v[o + 6]!);
    if (!e.isStatic && i + 1 < n && t > e.t[i]!) {
      const f = (t - e.t[i]!) / (e.t[i + 1]! - e.t[i]!);
      if (f > 0 && f <= 1) {
        const o2 = o + 7;
        _p.lerp(new Vector3(e.v[o2]!, e.v[o2 + 1]!, e.v[o2 + 2]!), f);
        _q2.set(e.v[o2 + 3]!, e.v[o2 + 4]!, e.v[o2 + 5]!, e.v[o2 + 6]!);
        _q.slerp(_q2, f);
      }
    }
    _q.normalize();
    out.compose(_p, _q, _s);
    return true;
  }

  /** Transform of `frame` expressed in the root of its tree. */
  toRoot(frame: string, t: number): { root: string; m: Matrix4 } {
    const m = new Matrix4();
    const tmp = new Matrix4();
    let f = frame;
    for (let i = 0; i < 100; i++) {
      const e = this.edges.get(f);
      if (!e) break;
      if (this.local(f, t, tmp)) m.premultiply(tmp);
      f = e.parent;
    }
    return { root: f, m };
  }

  /** Matrix that maps points expressed in `source` into `target`, or undefined if unconnected. */
  lookup(target: string, source: string, t: number): Matrix4 | undefined {
    if (target === source) return new Matrix4();
    const a = this.toRoot(target, t);
    const b = this.toRoot(source, t);
    if (a.root !== b.root) return undefined;
    return a.m.invert().multiply(b.m);
  }
}

export const BASE_CANDIDATES = ["base_link", "base_footprint", "base", "ego_vehicle", "vehicle", "ego", "body", "imu_link"];

export function pickBaseFrame(tf: TfBuffer): string | undefined {
  const frames = tf.frames();
  for (const c of BASE_CANDIDATES) if (frames.includes(c)) return c;
  return tf.roots()[0];
}
