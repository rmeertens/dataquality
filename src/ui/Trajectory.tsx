import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Analysis } from "../analysis/scan";
import { indexAt } from "../analysis/scan";
import { trackOf, type Track } from "../analysis/checks";
import { fmt } from "../analysis/stats";
import { SENSOR_COLORS } from "./Scene3D";

interface Props {
  a: Analysis;
  runs: Analysis[];
  t: number;
  onSeek: (t: number) => void;
}

const H = 600;

export function Trajectory({ a, runs, t, onSeek }: Props) {
  const tracks = useMemo(() => a.topics.map(trackOf).filter((x): x is Track => x != undefined), [a]);
  const [topic, setTopic] = useState(() => (tracks.find((x) => x.jumps.length > 0) ?? tracks.find((x) => x.kind === "pose") ?? tracks[0])?.topic ?? "");
  const [allRuns, setAllRuns] = useState(true);
  const ref = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(900);
  const view = useRef<{ x0: number; y0: number; s: number } | undefined>(undefined);
  useEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [tracks.length]);

  // The same topic in every loaded file, so consecutive runs can be compared.
  const shown = useMemo(() => {
    const list = allRuns && runs.length > 1 ? runs : [a];
    return list.flatMap((run) => {
      const info = run.byTopic.get(topic);
      const tr = info && trackOf(info);
      return tr ? [{ run, tr }] : [];
    });
  }, [a, runs, topic, allRuns]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || shown.length === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, H);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const { tr } of shown)
      for (let i = 0; i < tr.t.length; i++) {
        const x = tr.xy[i * 2]!;
        const y = tr.xy[i * 2 + 1]!;
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    const s = Math.min((width - 80) / Math.max(maxX - minX, 1), (H - 80) / Math.max(maxY - minY, 1));
    const x0 = (minX + maxX) / 2;
    const y0 = (minY + maxY) / 2;
    view.current = { x0, y0, s };
    const P = (x: number, y: number): [number, number] => [width / 2 + (x - x0) * s, H / 2 - (y - y0) * s];
    // Grid with a readable spacing.
    const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 5000].find((g) => g * s > 50) ?? 10000;
    ctx.strokeStyle = "#1c222c";
    ctx.fillStyle = "#6e7681";
    ctx.font = "11px ui-monospace, monospace";
    for (let gx = Math.ceil((x0 - width / 2 / s) / step) * step; gx < x0 + width / 2 / s; gx += step) {
      const [px] = P(gx, 0);
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, H);
      ctx.stroke();
      ctx.fillText(`${gx} m`, px + 3, H - 4);
    }
    for (let gy = Math.ceil((y0 - H / 2 / s) / step) * step; gy < y0 + H / 2 / s; gy += step) {
      const [, py] = P(0, gy);
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(width, py);
      ctx.stroke();
      ctx.fillText(`${gy} m`, 3, py - 3);
    }
    shown.forEach(({ run, tr }, k) => {
      const color = SENSOR_COLORS[runs.indexOf(run) % SENSOR_COLORS.length]!;
      const jumpAt = new Set(tr.jumps.map((j) => j.i));
      ctx.lineWidth = run === a ? 2 : 1.5;
      ctx.strokeStyle = color;
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i < tr.t.length; i++) {
        const x = tr.xy[i * 2]!;
        const y = tr.xy[i * 2 + 1]!;
        if (!Number.isFinite(x) || !Number.isFinite(y) || jumpAt.has(i)) {
          pen = false;
          if (!Number.isFinite(x)) continue;
        }
        const [px, py] = P(x, y);
        if (pen) ctx.lineTo(px, py);
        else ctx.moveTo(px, py);
        pen = true;
      }
      ctx.stroke();
      // Jumps: dashed red line between the two positions.
      ctx.strokeStyle = "#ff4d4d";
      ctx.setLineDash([5, 4]);
      for (const j of tr.jumps) {
        const [ax, ay] = P(tr.xy[j.i * 2 - 2]!, tr.xy[j.i * 2 - 1]!);
        const [bx, by] = P(tr.xy[j.i * 2]!, tr.xy[j.i * 2 + 1]!);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.fillStyle = "#ff4d4d";
        ctx.fillText(`jump ${fmt.m(j.d)} @ ${fmt.t(j.t)}`, bx + 8, by - 8);
      }
      ctx.setLineDash([]);
      const n = tr.t.length;
      const [sx, sy] = P(tr.xy[0]!, tr.xy[1]!);
      const [ex, ey] = P(tr.xy[n * 2 - 2]!, tr.xy[n * 2 - 1]!);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(sx, sy, 6, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillRect(ex - 6, ey - 6, 12, 12);
      ctx.fillStyle = "#e6edf3";
      const tag = shown.length > 1 ? ` ${run.name}` : "";
      ctx.fillText(`start${tag}`, sx + 10, sy + 4 + k * 12);
      ctx.fillText(`end${tag}`, ex + 10, ey + 16 + k * 12);
      if (run === a) {
        const i = indexAt(tr.t, t);
        const [cx, cy] = P(tr.xy[i * 2]!, tr.xy[i * 2 + 1]!);
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, 8, 0, 2 * Math.PI);
        ctx.stroke();
      }
    });
  }, [shown, t, width]);

  if (tracks.length === 0) return <p class="pad hint">No pose, odometry or GPS topics in this recording.</p>;
  const current = tracks.find((x) => x.topic === topic);
  const click = (e: MouseEvent) => {
    const v = view.current;
    const tr = current;
    if (!v || !tr) return;
    const r = ref.current!.getBoundingClientRect();
    const x = v.x0 + (e.clientX - r.left - width / 2) / v.s;
    const y = v.y0 - (e.clientY - r.top - H / 2) / v.s;
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < tr.t.length; i++) {
      const d = Math.hypot(tr.xy[i * 2]! - x, tr.xy[i * 2 + 1]! - y);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    onSeek(tr.t[best]!);
  };
  return (
    <div class="pad">
      <p class="hint">
        The path of the robot from above: circle = start, square = end, dashed red = a jump no robot can make. Drop the recordings of consecutive runs together to see whether each run starts where the previous one ended. Click the path to
        move the time cursor.
      </p>
      <div class="controls">
        <label>
          Source{" "}
          <select value={topic} onChange={(e) => setTopic((e.target as HTMLSelectElement).value)}>
            {tracks.map((x) => (
              <option value={x.topic}>
                {x.topic} ({x.kind})
              </option>
            ))}
          </select>
        </label>
        {runs.length > 1 && (
          <label class="toggle">
            <input type="checkbox" checked={allRuns} onChange={(e) => setAllRuns((e.target as HTMLInputElement).checked)} /> Show all {runs.length} loaded files
          </label>
        )}
        {current && (
          <span class="val">
            {fmt.m(current.length)} travelled · {current.jumps.length} jump{current.jumps.length === 1 ? "" : "s"}
          </span>
        )}
      </div>
      <div>
        <canvas ref={ref} onClick={click} style={{ width: "100%", height: `${H}px` }} />
      </div>
    </div>
  );
}
