import { useEffect, useState } from "preact/hooks";

/** Time window shared by every time plot, so zooming one zooms all. undefined = whole recording. */
export type Zoom = [min: number, max: number] | undefined;

let current: Zoom;
const listeners = new Set<() => void>();

export function getZoom(): Zoom {
  return current;
}

export function setZoom(z: Zoom): void {
  if (z && !(z[1] - z[0] > 1e-6)) return;
  current = z;
  for (const l of listeners) l();
}

export function subscribeZoom(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useZoom(): Zoom {
  const [z, set] = useState(current);
  useEffect(() => subscribeZoom(() => set(current)), []);
  return z;
}

/** Zoom by `factor` around time `at`, clamped to [0, duration]. */
export function zoomAround(full: [number, number], at: number, factor: number): void {
  const [lo, hi] = current ?? full;
  let min = at - (at - lo) * factor;
  let max = at + (hi - at) * factor;
  min = Math.max(full[0], min);
  max = Math.min(full[1], max);
  if (max - min >= (full[1] - full[0]) * 0.999) setZoom(undefined);
  else setZoom([min, max]);
}

export function panBy(full: [number, number], dt: number): void {
  if (!current) return;
  const w = current[1] - current[0];
  const min = Math.max(full[0], Math.min(full[1] - w, current[0] + dt));
  setZoom([min, min + w]);
}

/** Wheel = zoom around the pointer; shift+wheel or a sideways swipe = pan. */
export function wheelZoom(e: WheelEvent, full: [number, number], at: number): void {
  e.preventDefault();
  const [lo, hi] = current ?? full;
  if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) panBy(full, ((e.deltaX || e.deltaY) / 600) * (hi - lo));
  else zoomAround(full, at, Math.exp(e.deltaY * 0.0015));
}
