import { useEffect, useRef, useState } from "preact/hooks";
import { indexAt, loadMessage, type Analysis, type TopicInfo } from "../analysis/scan";
import { rateStats } from "../analysis/stats";
import { toCloud, toImage, type NCloud } from "../mcap/normalize";
import { decodeImage } from "../analysis/image";

/** Runs an async loader whenever deps change; stale results are dropped. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { value?: T; error?: string; loading: boolean } {
  const [state, setState] = useState<{ value?: T; error?: string; loading: boolean }>({ loading: true });
  const gen = useRef(0);
  useEffect(() => {
    const mine = ++gen.current;
    setState((s) => ({ ...s, loading: true }));
    fn().then(
      (value) => mine === gen.current && setState({ value, loading: false }),
      (err) => mine === gen.current && setState({ error: String(err?.message ?? err), loading: false }),
    );
  }, deps);
  return state;
}

/** Time of message i on the best clock for that topic, in seconds since file start. */
export function sensorTime(info: TopicInfo, i: number): number {
  return rateStats(info).times[i] ?? info.log[i]!;
}

export interface Frame {
  index: number;
  bitmap: ImageBitmap;
  frameId: string;
  /** Sensor time (header stamp when usable). */
  time: number;
  log: number;
  encoding: string;
}

const bitmapCache = new Map<string, Promise<Frame | undefined>>();

export function loadFrame(a: Analysis, topic: string, t: number): Promise<Frame | undefined> {
  const info = a.byTopic.get(topic);
  if (!info || info.count === 0) return Promise.resolve(undefined);
  const index = indexAt(info.log, t);
  const key = `${a.id}\n${topic}\n${index}`;
  let p = bitmapCache.get(key);
  if (!p) {
    p = (async () => {
      const msg = await loadMessage(a, topic, index);
      if (msg == undefined) return undefined;
      const img = toImage(msg);
      const bitmap = await decodeImage(img);
      return { index, bitmap, frameId: img.frameId, time: sensorTime(info, index), log: info.log[index]!, encoding: img.encoding };
    })();
    bitmapCache.set(key, p);
    if (bitmapCache.size > 64) {
      const first = bitmapCache.keys().next().value!;
      bitmapCache.delete(first);
    }
  }
  return p;
}

export interface Scan {
  index: number;
  cloud: NCloud;
  time: number;
  log: number;
}

export async function loadScan(a: Analysis, topic: string, index: number): Promise<Scan | undefined> {
  const info = a.byTopic.get(topic);
  if (!info || index < 0 || index >= info.count) return undefined;
  const msg = await loadMessage(a, topic, index);
  if (msg == undefined) return undefined;
  return { index, cloud: toCloud(msg, info.schema), time: sensorTime(info, index), log: info.log[index]! };
}

export function imageTopics(a: Analysis): TopicInfo[] {
  return a.topics.filter((t) => t.kind === "image" && t.count > 0);
}
export function cloudTopics(a: Analysis): TopicInfo[] {
  return a.topics.filter((t) => t.kind === "cloud" && t.count > 0);
}

export function drawBitmap(canvas: HTMLCanvasElement, bitmap: ImageBitmap): CanvasRenderingContext2D {
  if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
  }
  const ctx = canvas.getContext("2d")!;
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.drawImage(bitmap, 0, 0);
  return ctx;
}
