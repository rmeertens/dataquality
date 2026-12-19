import type { TopicInfo } from "./scan";

export function quantile(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export function sortedCopy(a: ArrayLike<number>): Float64Array {
  return Float64Array.from(a).filter((v) => Number.isFinite(v)).sort();
}

export function median(a: ArrayLike<number>): number {
  return quantile(sortedCopy(a), 0.5);
}

export interface RateStats {
  /** Which clock the numbers are based on. */
  base: "header stamp" | "log time";
  times: Float64Array;
  n: number;
  periodic: boolean;
  /** 1 / median period */
  hz: number;
  /** (n - 1) / span: what you actually got on average. */
  meanHz: number;
  medianPeriod: number;
  /** Std of the period relative to the median, ignoring gaps. */
  jitter: number;
  maxGap: number;
  maxGapAt: number;
  gaps: { t: number; dt: number; missed: number }[];
  dropped: number;
}

/** Use header stamps when they look usable: they are not affected by transport or recorder buffering. */
export function timeBase(info: TopicInfo): { base: RateStats["base"]; times: Float64Array } {
  if (info.hasStamp && info.count > 1) {
    let finite = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of info.stamp) {
      if (Number.isFinite(s)) {
        finite++;
        if (s < lo) lo = s;
        if (s > hi) hi = s;
      }
    }
    const logSpan = info.log[info.count - 1]! - info.log[0]!;
    if (finite >= info.count * 0.99 && hi - lo > logSpan * 0.5 && hi - lo < logSpan * 2 + 1) {
      return { base: "header stamp", times: info.stamp };
    }
  }
  return { base: "log time", times: info.log };
}

const cache = new WeakMap<TopicInfo, RateStats>();

export function rateStats(info: TopicInfo): RateStats {
  let r = cache.get(info);
  if (r) return r;
  const { base, times } = timeBase(info);
  const n = times.length;
  r = { base, times, n, periodic: false, hz: NaN, meanHz: NaN, medianPeriod: NaN, jitter: NaN, maxGap: NaN, maxGapAt: NaN, gaps: [], dropped: 0 };
  cache.set(info, r);
  if (n < 2) return r;
  const periods = new Float64Array(n - 1);
  for (let i = 1; i < n; i++) periods[i - 1] = times[i]! - times[i - 1]!;
  const sorted = sortedCopy(periods);
  const med = quantile(sorted, 0.5);
  r.medianPeriod = med;
  r.hz = med > 0 ? 1 / med : NaN;
  const span = times[n - 1]! - times[0]!;
  r.meanHz = span > 0 ? (n - 1) / span : NaN;
  r.periodic = n >= 8 && med > 0 && (quantile(sorted, 0.9) - quantile(sorted, 0.1)) / med < 0.6;
  let maxGap = -Infinity;
  let s = 0;
  let s2 = 0;
  let c = 0;
  for (let i = 0; i < periods.length; i++) {
    const p = periods[i]!;
    if (p > maxGap) {
      maxGap = p;
      r.maxGapAt = times[i]!;
    }
    if (r.periodic && p > 1.5 * med) {
      const missed = Math.max(1, Math.round(p / med) - 1);
      r.gaps.push({ t: times[i]!, dt: p, missed });
      r.dropped += missed;
    } else {
      s += p;
      s2 += p * p;
      c++;
    }
  }
  r.maxGap = maxGap;
  r.jitter = c > 1 && med > 0 ? Math.sqrt(Math.max(0, s2 / c - (s / c) ** 2)) / med : NaN;
  return r;
}

export const fmt = {
  hz: (v: number) => (Number.isFinite(v) ? (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + " Hz" : "–"),
  ms: (sec: number) => {
    if (!Number.isFinite(sec)) return "–";
    const a = Math.abs(sec);
    if (a >= 3600 * 24 * 365) return (sec / (3600 * 24 * 365.25)).toFixed(1) + " years";
    if (a >= 3600 * 48) return (sec / 86400).toFixed(1) + " days";
    if (a >= 120) return (sec / 60).toFixed(1) + " min";
    if (a >= 10) return sec.toFixed(1) + " s";
    if (a >= 1) return sec.toFixed(2) + " s";
    if (a >= 0.01) return (sec * 1e3).toFixed(1) + " ms";
    return (sec * 1e3).toFixed(2) + " ms";
  },
  pct: (f: number) => (Number.isFinite(f) ? (f * 100).toFixed(f < 0.1 ? 1 : 0) + "%" : "–"),
  t: (sec: number) => (Number.isFinite(sec) ? sec.toFixed(2) + " s" : "–"),
  m: (v: number) => (Number.isFinite(v) ? (Math.abs(v) >= 1000 ? (v / 1000).toFixed(2) + " km" : v.toFixed(2) + " m") : "–"),
  bytes: (b: number) => {
    if (b >= 1e9) return (b / 1e9).toFixed(2) + " GB";
    if (b >= 1e6) return (b / 1e6).toFixed(1) + " MB";
    if (b >= 1e3) return (b / 1e3).toFixed(1) + " kB";
    return b + " B";
  },
  n: (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : "–"),
};

/** Metres east/north of the first fix (good enough over a single run). */
export function llaToLocal(lla: Float64Array): Float64Array {
  const n = lla.length / 3;
  const out = new Float64Array(n * 2);
  let i0 = 0;
  while (i0 < n && !(Number.isFinite(lla[i0 * 3]!) && Number.isFinite(lla[i0 * 3 + 1]!))) i0++;
  if (i0 >= n) return out.fill(NaN);
  const lat0 = lla[i0 * 3]!;
  const lon0 = lla[i0 * 3 + 1]!;
  const R = 6378137;
  const c = Math.cos((lat0 * Math.PI) / 180);
  for (let i = 0; i < n; i++) {
    out[i * 2] = (((lla[i * 3 + 1]! - lon0) * Math.PI) / 180) * R * c;
    out[i * 2 + 1] = (((lla[i * 3]! - lat0) * Math.PI) / 180) * R;
  }
  return out;
}
