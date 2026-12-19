import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type * as THREE from "three";
import type { Analysis, TopicInfo } from "../analysis/scan";
import { indexAt, SECTORS } from "../analysis/scan";
import { pickBaseFrame } from "../analysis/tf";
import { depthColor } from "../analysis/camera";
import { cloudTopics, loadScan, useAsync } from "./hooks";
import { Plot } from "./Plot";
import { setZoom, useZoom, wheelZoom } from "./zoom";
import { pointsObject, Scene3D, SENSOR_COLORS } from "./Scene3D";

interface Props {
  a: Analysis;
  t: number;
  onSeek: (t: number) => void;
}

function SectorMap({ a, info, t, onSeek }: Props & { info: TopicInfo }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const samples = info.cloud?.samples ?? [];
  useEffect(() => {
    const canvas = ref.current!;
    const n = samples.length;
    canvas.width = Math.max(1, n);
    canvas.height = SECTORS;
    const ctx = canvas.getContext("2d")!;
    const img = ctx.createImageData(canvas.width, SECTORS);
    let max = 1;
    for (const s of samples) for (const v of s.sectors) if (v > max) max = v;
    samples.forEach((s, x) => {
      for (let k = 0; k < SECTORS; k++) {
        const v = Math.sqrt(s.sectors[k]! / max);
        const o = ((SECTORS - 1 - k) * canvas.width + x) * 4;
        img.data[o] = 20 + v * 70;
        img.data[o + 1] = 25 + v * 200;
        img.data[o + 2] = 40 + v * 215;
        img.data[o + 3] = 255;
      }
    });
    ctx.putImageData(img, 0, 0);
  }, [info]);
  const zoom = useZoom();
  if (samples.length < 2) return null;
  const s0 = samples[0]!.t;
  const s1 = samples[samples.length - 1]!.t;
  const t0 = zoom ? zoom[0] : s0;
  const t1 = zoom ? zoom[1] : s1;
  // The canvas always holds the whole recording; zooming stretches and shifts it inside the clipped wrapper.
  const scale = (s1 - s0) / (t1 - t0 || 1);
  const shift = ((s0 - t0) / (t1 - t0 || 1)) * 100;
  return (
    <div class="sector">
      <div class="sector-title">{info.topic}: returns per 5° of azimuth over time (top = +180°, left side; bottom = −180°). Dark bands are blind sectors.</div>
      <div
        class="sector-wrap"
        style={{ overflow: "hidden" }}
        onWheel={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          wheelZoom(e, [0, a.duration], t0 + ((e.clientX - r.left) / r.width) * (t1 - t0));
        }}
        onDblClick={() => setZoom(undefined)}
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          onSeek(t0 + ((e.clientX - r.left) / r.width) * (t1 - t0));
        }}
      >
        <canvas ref={ref} style={{ width: `${scale * 100}%`, marginLeft: `${shift}%`, maxWidth: "none" }} />
        <div class="cursor" style={{ left: `${Math.max(0, Math.min(1, (t - t0) / (t1 - t0 || 1))) * 100}%` }} />
      </div>
    </div>
  );
}

export function Lidar({ a, t, onSeek }: Props) {
  const clouds = useMemo(() => cloudTopics(a), [a]);
  const base = useMemo(() => pickBaseFrame(a.tf), [a]);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [colour, setColour] = useState<"sensor" | "height" | "range" | "intensity">("sensor");
  const [accumulate, setAccumulate] = useState(1);
  const [fixed, setFixed] = useState(false);
  const [size, setSize] = useState(2);

  const frames = a.tf.frames();
  // Fixed frame: the root of the tree the base frame hangs in (e.g. map or odom), when there is one.
  const world = base && a.tf.rootOf(base) !== base ? a.tf.rootOf(base) : undefined;
  const target = fixed && world ? world : base;

  const data = useAsync(async () => {
    const out: { topic: string; ci: number; xyz: Float32Array; raw: Float32Array; intensity?: Float32Array; note?: string }[] = [];
    for (const [ci, info] of clouds.entries()) {
      if (off.has(info.topic)) continue;
      const centre = indexAt(info.log, t);
      for (let k = 0; k < accumulate; k++) {
        const scan = await loadScan(a, info.topic, centre - k * (fixed ? 3 : 1));
        if (!scan) continue;
        const src = scan.cloud.xyz;
        let xyz = src;
        let note: string | undefined;
        const m = target && frames.includes(scan.cloud.frameId) ? a.tf.lookup(target, scan.cloud.frameId, scan.log) : undefined;
        if (m) {
          const e = m.elements;
          xyz = new Float32Array(src.length);
          for (let i = 0; i < src.length; i += 3) {
            const x = src[i]!;
            const y = src[i + 1]!;
            const z = src[i + 2]!;
            xyz[i] = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
            xyz[i + 1] = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
            xyz[i + 2] = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
          }
        } else if (clouds.length > 1 || fixed) note = `no transform from "${scan.cloud.frameId}"${target ? ` to "${target}"` : ""}: shown in its own frame`;
        out.push({ topic: info.topic, ci, xyz, raw: src, intensity: scan.cloud.intensity, note });
      }
    }
    return out;
  }, [a, t, off, accumulate, fixed]);

  const build = (group: THREE.Group) => {
    for (const d of data.value ?? []) {
      const n = d.xyz.length / 3;
      let col: string | Float32Array = SENSOR_COLORS[d.ci % SENSOR_COLORS.length]!;
      if (colour !== "sensor") {
        col = new Float32Array(n * 3);
        let imax = 1e-6;
        if (colour === "intensity" && d.intensity) for (const v of d.intensity) if (v > imax) imax = v;
        for (let i = 0; i < n; i++) {
          let f: number;
          if (colour === "height") f = (d.xyz[i * 3 + 2]! + 2) / 6;
          else if (colour === "range") f = Math.hypot(d.raw[i * 3]!, d.raw[i * 3 + 1]!, d.raw[i * 3 + 2]!) / 50;
          else f = d.intensity ? d.intensity[i]! / imax : 0;
          const c = depthColor(f);
          col[i * 3] = c[0] / 255;
          col[i * 3 + 1] = c[1] / 255;
          col[i * 3 + 2] = c[2] / 255;
        }
      }
      group.add(pointsObject(d.xyz, col, size));
    }
  };

  const counts = useMemo(() => {
    const xs = [...new Set(clouds.flatMap((c) => (c.cloud?.samples ?? []).map((s) => s.t)))].sort((p, q) => p - q);
    const at = new Map(xs.map((x, i) => [x, i]));
    const ys = clouds.map((c) => {
      const y = new Array<number | null>(xs.length).fill(null);
      for (const s of c.cloud?.samples ?? []) y[at.get(s.t)!] = s.valid;
      return y as unknown as number[];
    });
    return { xs, ys };
  }, [clouds]);

  if (clouds.length === 0) return <p class="pad hint">No point cloud or laser scan topics in this recording.</p>;
  const notes = [...new Set((data.value ?? []).map((d) => d.note).filter(Boolean))];
  return (
    <div class="pad">
      <p class="hint">
        All LiDARs in one frame{target ? <> (<code>{target}</code>)</> : null}, one colour per sensor. Walls and the ground seen by two sensors should coincide: a double wall means the LiDAR-to-LiDAR calibration is off. Accumulate scans in
        the fixed frame while driving: static objects should stay sharp; smearing points at the vehicle pose, the LiDAR-to-vehicle calibration or the timestamps. Drag to rotate, scroll to zoom, right-drag to pan.
      </p>
      <div class="controls">
        {clouds.map((c, i) => (
          <label class="toggle">
            <input
              type="checkbox"
              checked={!off.has(c.topic)}
              onChange={() => {
                const next = new Set(off);
                if (!next.delete(c.topic)) next.add(c.topic);
                setOff(next);
              }}
            />{" "}
            <span class="swatch" style={{ background: SENSOR_COLORS[i % SENSOR_COLORS.length] }} /> {c.topic}
          </label>
        ))}
        <label>
          Colour{" "}
          <select value={colour} onChange={(e) => setColour((e.target as HTMLSelectElement).value as typeof colour)}>
            <option value="sensor">per sensor</option>
            <option value="height">height</option>
            <option value="range">range</option>
            <option value="intensity">intensity</option>
          </select>
        </label>
        <label>
          Accumulate <input type="range" min="1" max="20" step="1" value={accumulate} onInput={(e) => setAccumulate(Number((e.target as HTMLInputElement).value))} /> <span class="val">{accumulate} scan{accumulate > 1 ? "s" : ""}</span>
        </label>
        {world && (
          <label class="toggle">
            <input type="checkbox" checked={fixed} onChange={(e) => setFixed((e.target as HTMLInputElement).checked)} /> Fixed frame ({world})
          </label>
        )}
        <label>
          Point size <input type="range" min="1" max="6" step="0.5" value={size} onInput={(e) => setSize(Number((e.target as HTMLInputElement).value))} />
        </label>
      </div>
      {notes.map((n) => (
        <p class="error">{n}</p>
      ))}
      {data.error && <p class="error">{data.error}</p>}
      <Scene3D build={build} deps={[data.value, colour, size]} extent={fixed ? 60 : 35} />
      {counts.xs.length > 1 && (
        <Plot
          title="Valid points per scan"
          x={counts.xs}
          ys={counts.ys}
          series={clouds.map((c, i) => ({ label: c.topic, color: SENSOR_COLORS[i % SENSOR_COLORS.length]!, points: true }))}
          yLabel="points"
          cursor={t}
          onSeek={onSeek}
          xRange={[0, a.duration]}
        />
      )}
      {clouds.map((c) => (
        <SectorMap key={c.topic} a={a} info={c} t={t} onSeek={onSeek} />
      ))}
    </div>
  );
}
