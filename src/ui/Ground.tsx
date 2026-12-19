import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Analysis } from "../analysis/scan";
import { indexAt } from "../analysis/scan";
import { matchCamInfo } from "../analysis/checks";
import { makeProjector } from "../analysis/camera";
import { pickBaseFrame } from "../analysis/tf";
import { cloudTopics, imageTopics, loadFrame, loadScan, useAsync } from "./hooks";
import { SENSOR_COLORS } from "./Scene3D";

const SIZE = 640;

/** Warps every camera onto the ground plane of the base frame (inverse perspective mapping). */
export function Ground({ a, t }: { a: Analysis; t: number }) {
  const cams = useMemo(() => imageTopics(a), [a]);
  const clouds = useMemo(() => cloudTopics(a), [a]);
  const base = useMemo(() => pickBaseFrame(a.tf), [a]);
  const [range, setRange] = useState(20);
  const [groundZ, setGroundZ] = useState(0);
  const [mode, setMode] = useState<"average" | "tint">("average");
  const [lidar, setLidar] = useState(true);
  const [off, setOff] = useState<Set<string>>(new Set());
  const ref = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState("");

  const data = useAsync(async () => {
    const frames = await Promise.all(cams.filter((c) => !off.has(c.topic)).map(async (c) => ({ info: c, frame: await loadFrame(a, c.topic, t).catch(() => undefined) })));
    const scans = lidar ? await Promise.all(clouds.map((c) => loadScan(a, c.topic, indexAt(c.log, t)))) : [];
    return { frames, scans };
  }, [a, t, lidar, off]);

  useEffect(() => {
    const d = data.value;
    const canvas = ref.current;
    if (!d || !canvas || !base) return;
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext("2d")!;
    const out = ctx.createImageData(SIZE, SIZE);
    const acc = new Float32Array(SIZE * SIZE * 3);
    const cnt = new Uint8Array(SIZE * SIZE);
    const skipped: string[] = [];
    const uv: [number, number] = [0, 0];
    const scratch = new OffscreenCanvas(1, 1);
    d.frames.forEach(({ info, frame }, ci) => {
      if (!frame) return skipped.push(`${info.topic} (no image)`);
      const cal = matchCamInfo(a, info)?.caminfo?.first;
      const proj = cal && makeProjector(cal, /rect/.test(info.topic));
      if (!proj) return skipped.push(`${info.topic} (no calibration)`);
      const m = a.tf.lookup(frame.frameId || cal!.frameId, base, frame.log);
      if (!m) return skipped.push(`${info.topic} (no transform to ${base})`);
      const e = m.elements;
      const w = frame.bitmap.width;
      const h = frame.bitmap.height;
      scratch.width = w;
      scratch.height = h;
      const sc = scratch.getContext("2d", { willReadFrequently: true })!;
      sc.drawImage(frame.bitmap, 0, 0);
      const px = sc.getImageData(0, 0, w, h).data;
      const sx = w / (proj.width || w);
      const sy = h / (proj.height || h);
      const tint = mode === "tint" ? SENSOR_COLORS[ci % SENSOR_COLORS.length]! : undefined;
      const tr = tint ? parseInt(tint.slice(1, 3), 16) / 255 : 1;
      const tg = tint ? parseInt(tint.slice(3, 5), 16) / 255 : 1;
      const tb = tint ? parseInt(tint.slice(5, 7), 16) / 255 : 1;
      for (let row = 0; row < SIZE; row++) {
        // Screen up = +x (forward), screen left = +y (left): a top-down view following ISO 8855.
        const x = (0.5 - (row + 0.5) / SIZE) * 2 * range;
        for (let col = 0; col < SIZE; col++) {
          const y = (0.5 - (col + 0.5) / SIZE) * 2 * range;
          const cx = e[0]! * x + e[4]! * y + e[8]! * groundZ + e[12]!;
          const cy = e[1]! * x + e[5]! * y + e[9]! * groundZ + e[13]!;
          const cz = e[2]! * x + e[6]! * y + e[10]! * groundZ + e[14]!;
          if (!proj.project(cx, cy, cz, uv)) continue;
          const u = Math.floor(uv[0] * sx);
          const v = Math.floor(uv[1] * sy);
          if (u < 0 || v < 0 || u >= w || v >= h) continue;
          const s = (v * w + u) * 4;
          const o = row * SIZE + col;
          acc[o * 3] += px[s]! * tr;
          acc[o * 3 + 1] += px[s + 1]! * tg;
          acc[o * 3 + 2] += px[s + 2]! * tb;
          cnt[o]++;
        }
      }
    });
    for (let o = 0; o < SIZE * SIZE; o++) {
      const n = cnt[o]!;
      out.data[o * 4] = n ? acc[o * 3]! / n : 13;
      out.data[o * 4 + 1] = n ? acc[o * 3 + 1]! / n : 17;
      out.data[o * 4 + 2] = n ? acc[o * 3 + 2]! / n : 23;
      out.data[o * 4 + 3] = 255;
    }
    ctx.putImageData(out, 0, 0);
    const toPx = (x: number, y: number): [number, number] => [(0.5 - y / (2 * range)) * SIZE, (0.5 - x / (2 * range)) * SIZE];
    d.scans.forEach((scan, si) => {
      if (!scan) return;
      const m = a.tf.lookup(base, scan.cloud.frameId, scan.log);
      if (!m) return skipped.push(`${scan.cloud.frameId} (no transform to ${base})`);
      const e = m.elements;
      ctx.fillStyle = SENSOR_COLORS[(si + 3) % SENSOR_COLORS.length]!;
      const xyz = scan.cloud.xyz;
      for (let i = 0; i < xyz.length; i += 3) {
        const x = e[0]! * xyz[i]! + e[4]! * xyz[i + 1]! + e[8]! * xyz[i + 2]! + e[12]!;
        const y = e[1]! * xyz[i]! + e[5]! * xyz[i + 1]! + e[9]! * xyz[i + 2]! + e[13]!;
        const z = e[2]! * xyz[i]! + e[6]! * xyz[i + 1]! + e[10]! * xyz[i + 2]! + e[14]!;
        if (z < groundZ + 0.3) continue; // only things that stick out of the ground
        const [u, v] = toPx(x, y);
        ctx.fillRect(u - 1, v - 1, 2, 2);
      }
    });
    // Vehicle origin and axes.
    const [ox, oy] = toPx(0, 0);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ff5555";
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(...toPx(2, 0));
    ctx.stroke();
    ctx.strokeStyle = "#55ff55";
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(...toPx(0, 2));
    ctx.stroke();
    setStatus(skipped.length ? `Left out: ${skipped.join(", ")}` : "");
  }, [data.value, range, groundZ, mode]);

  if (cams.length === 0) return <p class="pad hint">This view needs camera topics.</p>;
  if (!base) return <p class="pad hint">This view needs a transform tree (/tf, /tf_static) to know where the cameras are mounted.</p>;
  return (
    <div class="pad">
      <p class="hint">
        All cameras projected down onto the ground plane of <code>{base}</code>, seen from above (red = x forward, green = y left). Lane markings and kerbs should run straight through from one camera into the next. Where two cameras
        overlap they are averaged, so a bad calibration shows up as ghosting or a kink at the seam. Dots are LiDAR returns above the ground: they should stand at the foot of the objects in the images.
      </p>
      <div class="controls">
        <label>
          Range <input type="range" min="5" max="60" step="1" value={range} onInput={(e) => setRange(Number((e.target as HTMLInputElement).value))} /> <span class="val">±{range} m</span>
        </label>
        <label>
          Ground height in {base}{" "}
          <input type="range" min="-3" max="3" step="0.05" value={groundZ} onInput={(e) => setGroundZ(Number((e.target as HTMLInputElement).value))} /> <span class="val">{groundZ.toFixed(2)} m</span>
        </label>
        <select value={mode} onChange={(e) => setMode((e.target as HTMLSelectElement).value as typeof mode)}>
          <option value="average">average overlaps</option>
          <option value="tint">tint per camera</option>
        </select>
        {clouds.length > 0 && (
          <label class="toggle">
            <input type="checkbox" checked={lidar} onChange={(e) => setLidar((e.target as HTMLInputElement).checked)} /> LiDAR
          </label>
        )}
        {cams.map((c) => (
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
            {c.topic}
          </label>
        ))}
      </div>
      <canvas ref={ref} class="square" />
      <p class="status">{status}</p>
    </div>
  );
}
