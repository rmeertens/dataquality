import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Analysis, TopicInfo } from "../analysis/scan";
import { GRID_H, GRID_W } from "../analysis/image";
import { fmt } from "../analysis/stats";
import { drawBitmap, imageTopics, loadFrame, useAsync } from "./hooks";
import { Plot } from "./Plot";
import { SENSOR_COLORS } from "./Scene3D";

interface Props {
  a: Analysis;
  t: number;
  onSeek: (t: number) => void;
}

function CameraTile({ a, info, t, grid }: { a: Analysis; info: TopicInfo; t: number; grid: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const frame = useAsync(() => loadFrame(a, info.topic, t), [a, info.topic, t]);
  const sample = useMemo(() => {
    const s = info.image?.samples ?? [];
    let best = s[0];
    for (const x of s) if (best && Math.abs(x.t - t) < Math.abs(best.t - t)) best = x;
    return best;
  }, [info, t]);
  useEffect(() => {
    const f = frame.value;
    if (!f || !ref.current) return;
    const ctx = drawBitmap(ref.current, f.bitmap);
    if (grid && sample) {
      // Local contrast per cell: cells without texture are tinted red.
      const cw = f.bitmap.width / GRID_W;
      const ch = f.bitmap.height / GRID_H;
      for (let i = 0; i < GRID_W * GRID_H; i++) {
        const v = sample.cellStd[i]!;
        if (v < 3) {
          ctx.fillStyle = "rgba(255,60,60,0.35)";
          ctx.fillRect((i % GRID_W) * cw, Math.floor(i / GRID_W) * ch, cw, ch);
        }
      }
    }
  }, [frame.value, grid, sample]);
  const f = frame.value;
  return (
    <div class="tile">
      <div class="tile-head">
        <b>{info.topic}</b>
        <span>{f ? `${f.bitmap.width}×${f.bitmap.height} ${f.encoding} · frame ${f.index + 1}/${info.count} · ${f.frameId || "no frame_id"}` : ""}</span>
      </div>
      {frame.error ? <p class="error">{frame.error}</p> : <canvas ref={ref} />}
      <div class="tile-foot">
        {f && <span>stamp {fmt.t(f.time)}</span>}
        {f && <span class={Math.abs(f.log - t) > 0.5 ? "bad" : ""}>Δ to cursor {fmt.ms(f.log - t)}</span>}
        {sample && <span>sharpness {fmt.n(sample.sharpness, 0)}</span>}
        {sample && <span>brightness {fmt.n(sample.mean, 0)}</span>}
      </div>
    </div>
  );
}

function Blend({ a, topics, t }: { a: Analysis; topics: TopicInfo[]; t: number }) {
  const [left, setLeft] = useState(topics[0]!.topic);
  const [right, setRight] = useState(topics[1]!.topic);
  const [mode, setMode] = useState<"blend" | "difference" | "anaglyph">("blend");
  const [mix, setMix] = useState(0.5);
  const ref = useRef<HTMLCanvasElement>(null);
  const frames = useAsync(() => Promise.all([loadFrame(a, left, t), loadFrame(a, right, t)]), [a, left, right, t]);
  useEffect(() => {
    const [l, r] = frames.value ?? [];
    if (!l || !r || !ref.current) return;
    const ctx = drawBitmap(ref.current, l.bitmap);
    const w = l.bitmap.width;
    const h = l.bitmap.height;
    if (mode === "blend") {
      ctx.globalAlpha = mix;
      ctx.drawImage(r.bitmap, 0, 0, w, h);
    } else if (mode === "difference") {
      ctx.globalCompositeOperation = "difference";
      ctx.drawImage(r.bitmap, 0, 0, w, h);
    } else {
      // red from the first camera, green/blue from the second
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = "#ff0000";
      ctx.fillRect(0, 0, w, h);
      const tmp = new OffscreenCanvas(w, h);
      const tc = tmp.getContext("2d")!;
      tc.drawImage(r.bitmap, 0, 0, w, h);
      tc.globalCompositeOperation = "multiply";
      tc.fillStyle = "#00ffff";
      tc.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "lighter";
      ctx.drawImage(tmp, 0, 0);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }, [frames.value, mode, mix]);
  const select = (value: string, set: (v: string) => void) => (
    <select value={value} onChange={(e) => set((e.target as HTMLSelectElement).value)}>
      {topics.map((x) => (
        <option value={x.topic}>{x.topic}</option>
      ))}
    </select>
  );
  return (
    <section>
      <h3>Blend two cameras</h3>
      <p class="hint">
        For a rectified stereo pair, objects should only shift horizontally between the two images; far objects should line up. Vertical offsets mean the stereo calibration is off.
      </p>
      <div class="controls">
        {select(left, setLeft)} {select(right, setRight)}
        <select value={mode} onChange={(e) => setMode((e.target as HTMLSelectElement).value as typeof mode)}>
          <option value="blend">blend</option>
          <option value="difference">difference</option>
          <option value="anaglyph">red / cyan</option>
        </select>
        {mode === "blend" && <input type="range" min="0" max="1" step="0.01" value={mix} onInput={(e) => setMix(Number((e.target as HTMLInputElement).value))} />}
      </div>
      <canvas ref={ref} class="blend" />
    </section>
  );
}

export function Cameras({ a, t, onSeek }: Props) {
  const topics = useMemo(() => imageTopics(a), [a]);
  const [grid, setGrid] = useState(false);
  const trends = useMemo(() => {
    // Samples are taken at different times per camera; put them on one shared, sorted time axis.
    const xs = [...new Set(topics.flatMap((c) => (c.image?.samples ?? []).map((s) => s.t)))].sort((p, q) => p - q);
    const at = new Map(xs.map((x, i) => [x, i]));
    const series = (key: "sharpness" | "mean") =>
      topics.map((c) => {
        const y = new Array<number | null>(xs.length).fill(null);
        for (const s of c.image?.samples ?? []) y[at.get(s.t)!] = s[key];
        return y as unknown as number[];
      });
    return { xs, sharp: series("sharpness"), mean: series("mean") };
  }, [topics]);
  if (topics.length === 0) return <p class="pad hint">No image topics in this recording.</p>;
  const series = topics.map((c, i) => ({ label: c.topic, color: SENSOR_COLORS[i % SENSOR_COLORS.length]!, points: true }));
  return (
    <div class="pad">
      <p class="hint">
        Every camera at the time cursor. Are they clean, in focus, the right way up, and is each one the camera its name says it is? Do they all show the same moment?
      </p>
      <div class="controls">
        <label class="toggle">
          <input type="checkbox" checked={grid} onChange={(e) => setGrid((e.target as HTMLInputElement).checked)} /> Highlight regions without texture
        </label>
      </div>
      <div class="tiles">
        {topics.map((info) => (
          <CameraTile key={info.topic} a={a} info={info} t={t} grid={grid} />
        ))}
      </div>
      {trends.xs.length > 1 && (
        <>
          <Plot title="Sharpness (variance of the Laplacian)" x={trends.xs} ys={trends.sharp} series={series} yLabel="sharpness" cursor={t} onSeek={onSeek} xRange={[0, a.duration]} />
          <Plot title="Mean brightness" x={trends.xs} ys={trends.mean} series={series} yLabel="brightness (0–255)" cursor={t} onSeek={onSeek} xRange={[0, a.duration]} />
        </>
      )}
      {topics.length > 1 && <Blend a={a} topics={topics} t={t} />}
    </div>
  );
}
