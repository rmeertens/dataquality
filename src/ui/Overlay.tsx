import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Analysis } from "../analysis/scan";
import { indexAt } from "../analysis/scan";
import { matchCamInfo } from "../analysis/checks";
import { depthColor, makeProjector } from "../analysis/camera";
import { fmt } from "../analysis/stats";
import { cloudTopics, drawBitmap, imageTopics, loadFrame, loadScan, useAsync } from "./hooks";

interface Props {
  a: Analysis;
  t: number;
}

export function Overlay({ a, t }: Props) {
  const cams = useMemo(() => imageTopics(a), [a]);
  const clouds = useMemo(() => cloudTopics(a), [a]);
  const [cam, setCam] = useState(cams[0]?.topic ?? "");
  const [cloud, setCloud] = useState(() => [...clouds].sort((x, y) => y.bytes - x.bytes)[0]?.topic ?? "");
  const [offset, setOffset] = useState(0);
  const [size, setSize] = useState(3);
  const [maxRange, setMaxRange] = useState(40);
  const [opacity, setOpacity] = useState(1);
  const ref = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState("");

  const data = useAsync(async () => {
    const frame = await loadFrame(a, cam, t);
    const info = a.byTopic.get(cloud);
    if (!frame || !info) return undefined;
    // Pair on sensor time: the scan closest to the image's own stamp, plus the manual offset.
    const sameClock = Math.abs(frame.time - frame.log) < 5;
    const want = (sameClock ? frame.time : frame.log) + offset;
    const times = sameClock && info.hasStamp ? info.stamp : info.log;
    const scan = await loadScan(a, cloud, indexAt(times, want));
    return { frame, scan };
  }, [a, cam, cloud, t, offset]);

  useEffect(() => {
    const d = data.value;
    if (!d || !ref.current) return;
    const ctx = drawBitmap(ref.current, d.frame.bitmap);
    const camInfo = a.byTopic.get(cam)!;
    const ciTopic = matchCamInfo(a, camInfo);
    if (!ciTopic?.caminfo) return setStatus("No camera calibration topic found for this camera, so points cannot be projected.");
    if (!d.scan) return setStatus("No scan at this time.");
    const proj = makeProjector(ciTopic.caminfo.first, /rect/.test(cam));
    if (!proj) return setStatus(`The calibration on ${ciTopic.topic} has no usable focal length.`);
    const camFrame = d.frame.frameId || ciTopic.caminfo.first.frameId;
    const m = a.tf.lookup(camFrame, d.scan.cloud.frameId, d.frame.log);
    if (!m) return setStatus(`No transform between "${d.scan.cloud.frameId}" and "${camFrame}": the extrinsics are missing from this file.`);
    const e = m.elements;
    const xyz = d.scan.cloud.xyz;
    const sx = d.frame.bitmap.width / (proj.width || d.frame.bitmap.width);
    const sy = d.frame.bitmap.height / (proj.height || d.frame.bitmap.height);
    const out: [number, number] = [0, 0];
    const px = Math.max(1, (size * d.frame.bitmap.width) / 640);
    ctx.globalAlpha = opacity;
    let drawn = 0;
    for (let i = 0; i < xyz.length; i += 3) {
      const x = xyz[i]!;
      const y = xyz[i + 1]!;
      const z = xyz[i + 2]!;
      const cx = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
      const cy = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
      const cz = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
      if (!proj.project(cx, cy, cz, out)) continue;
      const u = out[0] * sx;
      const v = out[1] * sy;
      if (u < 0 || v < 0 || u >= d.frame.bitmap.width || v >= d.frame.bitmap.height) continue;
      const c = depthColor(Math.hypot(cx, cy, cz) / maxRange);
      ctx.fillStyle = `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
      ctx.fillRect(u - px / 2, v - px / 2, px, px);
      drawn++;
    }
    ctx.globalAlpha = 1;
    setStatus(
      `${drawn.toLocaleString()} of ${(xyz.length / 3).toLocaleString()} points in view · image stamp ${fmt.t(d.frame.time)}, scan stamp ${fmt.t(d.scan.time)} (Δ ${fmt.ms(d.scan.time - d.frame.time)}) · ${d.scan.cloud.frameId} → ${camFrame} · ${proj.description} from ${ciTopic.topic}`,
    );
  }, [data.value, size, maxRange, opacity]);

  if (cams.length === 0 || clouds.length === 0) return <p class="pad hint">This view needs at least one camera and one LiDAR topic.</p>;
  const pick = (value: string, set: (v: string) => void, list: { topic: string }[]) => (
    <select value={value} onChange={(e) => set((e.target as HTMLSelectElement).value)}>
      {list.map((x) => (
        <option value={x.topic}>{x.topic}</option>
      ))}
    </select>
  );
  const slider = (label: string, value: number, set: (v: number) => void, min: number, max: number, step: number, text: string) => (
    <label>
      {label} <input type="range" min={min} max={max} step={step} value={value} onInput={(e) => set(Number((e.target as HTMLInputElement).value))} /> <span class="val">{text}</span>
    </label>
  );
  return (
    <div class="pad">
      <p class="hint">
        LiDAR points drawn on the camera image, coloured by distance (blue near, red far). Edges of objects in the point cloud should sit on the edges in the image. If they are shifted everywhere, suspect the extrinsics; if they only
        shift while moving or turning, suspect the timestamps: move the time offset until it fits to find out by how much.
      </p>
      <div class="controls">
        <label>Camera {pick(cam, setCam, cams)}</label>
        <label>LiDAR {pick(cloud, setCloud, clouds)}</label>
        {slider("Time offset", offset, setOffset, -0.5, 0.5, 0.01, `${offset >= 0 ? "+" : ""}${(offset * 1e3).toFixed(0)} ms`)}
        {slider("Point size", size, setSize, 1, 8, 0.5, String(size))}
        {slider("Colour range", maxRange, setMaxRange, 5, 150, 5, `${maxRange} m`)}
        {slider("Opacity", opacity, setOpacity, 0.1, 1, 0.05, opacity.toFixed(2))}
      </div>
      {data.error && <p class="error">{data.error}</p>}
      <canvas ref={ref} class="big" />
      <p class="status">{status}</p>
    </div>
  );
}
