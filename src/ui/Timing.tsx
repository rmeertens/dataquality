import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Analysis, TopicInfo } from "../analysis/scan";
import { fmt, rateStats } from "../analysis/stats";
import { Plot } from "./Plot";
import { setZoom, useZoom, wheelZoom } from "./zoom";

interface Props {
  a: Analysis;
  t: number;
  onSeek: (t: number) => void;
}

const ROW = 18;
const LABEL_W = 280;

function Timeline({ a, t, onSeek, selected, onSelect }: Props & { selected: string; onSelect: (topic: string) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const topics = useMemo(() => a.topics.filter((x) => x.count > 0), [a]);
  const [width, setWidth] = useState(1000);
  const zoom = useZoom();
  const [lo, hi] = zoom ?? [0, Math.max(a.duration, 1e-9)];
  const [sel, setSel] = useState<[number, number] | undefined>();
  const drag = useRef<{ x: number; moved: boolean } | undefined>(undefined);
  const timeAt = (clientX: number) => {
    const rect = ref.current!.getBoundingClientRect();
    return lo + (Math.max(0, Math.min(1, (clientX - rect.left - LABEL_W) / (rect.width - LABEL_W - 8)))) * (hi - lo);
  };
  useEffect(() => {
    const el = ref.current!;
    const onWheel = (e: WheelEvent) => {
      if (e.clientX - el.getBoundingClientRect().left < LABEL_W) return; // let the list scroll over the labels
      wheelZoom(e, [0, a.duration], timeAt(e.clientX));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });
  useEffect(() => {
    const el = ref.current!.parentElement!;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const canvas = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    const h = topics.length * ROW + 4;
    canvas.width = width * dpr;
    canvas.height = h * dpr;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, h);
    const plotW = width - LABEL_W - 8;
    const xOf = (time: number) => LABEL_W + Math.max(-2, Math.min(plotW + 2, ((time - lo) / (hi - lo)) * plotW));
    const visible = (topic: TopicInfo): [number, number] => {
      // log times are sorted: binary search the visible slice.
      const find = (v: number) => {
        let l = 0;
        let h = topic.count;
        while (l < h) {
          const m = (l + h) >> 1;
          if (topic.log[m]! < v) l = m + 1;
          else h = m;
        }
        return l;
      };
      return [find(lo), find(hi)];
    };
    ctx.font = "12px ui-monospace, monospace";
    ctx.textBaseline = "middle";
    topics.forEach((topic, row) => {
      const y = row * ROW + 2;
      if (topic.topic === selected) {
        ctx.fillStyle = "#1f2a3d";
        ctx.fillRect(0, y, width, ROW);
      }
      const r = rateStats(topic);
      const bad = r.gaps.length > 0;
      ctx.fillStyle = bad ? "#ff8f8f" : "#c8d1dc";
      let label = topic.topic;
      while (label.length > 4 && ctx.measureText(label).width > LABEL_W - 12) label = "…" + label.slice(2);
      ctx.fillText(label, 6, y + ROW / 2);
      // Message density: one alpha-blended tick per message.
      ctx.fillStyle = "#5aa9ff";
      const [i0, i1] = visible(topic);
      const perPx = (i1 - i0) / plotW;
      ctx.globalAlpha = perPx > 4 ? 0.9 : Math.max(0.25, Math.min(0.9, 1.2 / Math.max(1, perPx)));
      if (perPx > 4) {
        // Too dense for ticks: draw covered pixel columns.
        const cols = new Uint8Array(Math.ceil(plotW) + 1);
        for (let i = i0; i < i1; i++) cols[Math.max(0, Math.floor(xOf(topic.log[i]!) - LABEL_W))] = 1;
        let start = -1;
        for (let x = 0; x <= cols.length; x++) {
          if (cols[x] && start < 0) start = x;
          if (!cols[x] && start >= 0) {
            ctx.fillRect(LABEL_W + start, y + 4, x - start, ROW - 8);
            start = -1;
          }
        }
      } else {
        for (let i = i0; i < i1; i++) ctx.fillRect(xOf(topic.log[i]!), y + 3, perPx < 0.05 ? 2 : 1, ROW - 6);
      }
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = "#ff4d4d";
      for (const g of r.gaps) {
        // Gap times are on the topic's own clock; map onto the log-time axis via the offset at the first message.
        const shift = topic.log[0]! - r.times[0]!;
        if (g.t + g.dt + shift < lo || g.t + shift > hi) continue;
        const x0 = Math.max(LABEL_W, xOf(g.t + shift));
        ctx.fillRect(x0, y + 1, Math.max(2, xOf(g.t + g.dt + shift) - x0), ROW - 2);
      }
      ctx.globalAlpha = 1;
    });
    if (t >= lo && t <= hi) {
      ctx.strokeStyle = "#ffffff";
      ctx.beginPath();
      ctx.moveTo(xOf(t), 0);
      ctx.lineTo(xOf(t), h);
      ctx.stroke();
    }
    if (sel) {
      ctx.fillStyle = "rgba(90,169,255,0.2)";
      ctx.fillRect(xOf(sel[0]), 0, xOf(sel[1]) - xOf(sel[0]), h);
    }
  }, [a, t, width, selected, topics, lo, hi, sel]);

  const onDown = (e: MouseEvent) => {
    const rect = ref.current!.getBoundingClientRect();
    if (e.clientX - rect.left > LABEL_W) drag.current = { x: e.clientX, moved: false };
    const move = (ev: MouseEvent) => {
      const d = drag.current;
      if (!d) return;
      if (Math.abs(ev.clientX - d.x) > 4) d.moved = true;
      if (d.moved) setSel([timeAt(Math.min(d.x, ev.clientX)), timeAt(Math.max(d.x, ev.clientX))]);
    };
    const up = (ev: MouseEvent) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      const d = drag.current;
      drag.current = undefined;
      setSel(undefined);
      if (d?.moved) {
        setZoom([timeAt(Math.min(d.x, ev.clientX)), timeAt(Math.max(d.x, ev.clientX))]);
        return;
      }
      const row = Math.floor((ev.clientY - rect.top - 2) / ROW);
      if (topics[row]) onSelect(topics[row]!.topic);
      if (d) onSeek(Math.max(0, Math.min(a.duration, timeAt(ev.clientX))));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  return (
    <div>
      <div class="zoombar">
        <span>
          Showing {fmt.t(lo)} – {fmt.t(hi)}
          {zoom ? ` of ${fmt.t(a.duration)}` : " (whole recording)"}
        </span>
        <button disabled={!zoom} onClick={() => setZoom(undefined)}>
          Reset zoom
        </button>
      </div>
      <div class="timeline">
        <canvas ref={ref} onMouseDown={onDown} onDblClick={() => setZoom(undefined)} style={{ width: "100%" }} />
      </div>
    </div>
  );
}

function periods(times: Float64Array): { x: Float64Array; y: Float64Array } {
  const n = Math.max(0, times.length - 1);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = times[i + 1]!;
    y[i] = (times[i + 1]! - times[i]!) * 1e3;
  }
  return { x, y };
}

function TopicPlots({ a, info, t, onSeek }: Props & { info: TopicInfo }) {
  const data = useMemo(() => {
    const log = periods(info.log);
    const r = rateStats(info);
    const stampUsable = r.base === "header stamp";
    const stamp = stampUsable ? periods(info.stamp) : undefined;
    const lat = new Float64Array(info.count);
    let anyLat = false;
    for (let i = 0; i < info.count; i++) {
      lat[i] = (info.log[i]! - info.stamp[i]!) * 1e3;
      if (Number.isFinite(lat[i]!)) anyLat = true;
    }
    return { log, stamp, lat: anyLat ? lat : undefined, r };
  }, [info]);
  const r = data.r;
  const range: [number, number] = [0, a.duration];
  return (
    <div>
      <div class="facts">
        <span>
          <b>{info.topic}</b>
        </span>
        <span>{info.schemaName}</span>
        <span>{info.count.toLocaleString()} messages</span>
        <span>{r.periodic ? fmt.hz(r.hz) : "irregular"}</span>
        <span>median period {fmt.ms(r.medianPeriod)}</span>
        <span>jitter {fmt.pct(r.jitter)}</span>
        <span>largest gap {fmt.ms(r.maxGap)}</span>
        <span>est. dropped {r.dropped}</span>
        <span>rate measured on {r.base}</span>
      </div>
      {info.count > 1 && (
        <Plot
          title="Time between consecutive messages"
          x={data.log.x}
          ys={data.stamp ? [data.log.y, data.stamp.y] : [data.log.y]}
          series={[
            { label: "by record time (log_time)", color: "#5aa9ff", points: true },
            ...(data.stamp ? [{ label: "by header stamp", color: "#ffb454", points: true }] : []),
          ]}
          yLabel="period (ms)"
          cursor={t}
          onSeek={onSeek}
          xRange={range}
        />
      )}
      {data.lat ? (
        <Plot
          title="Latency: record time − header stamp"
          x={info.log}
          ys={[data.lat]}
          series={[{ label: "log_time − header.stamp", color: "#7ee787", points: true }]}
          yLabel="latency (ms)"
          cursor={t}
          onSeek={onSeek}
          xRange={range}
        />
      ) : (
        <p class="hint">This topic has no header stamp, so only the record time is known.</p>
      )}
    </div>
  );
}

export function Timing({ a, t, onSeek }: Props) {
  const first = useMemo(() => {
    const withGaps = a.topics.find((x) => rateStats(x).gaps.length > 0);
    return (withGaps ?? a.topics.find((x) => x.kind === "image" || x.kind === "cloud") ?? a.topics.find((x) => x.count > 0))?.topic ?? "";
  }, [a]);
  const [selected, setSelected] = useState(first);
  useEffect(() => setSelected(first), [first]);
  const info = a.byTopic.get(selected);
  return (
    <div class="pad">
      <p class="hint">
        One row per topic, one tick per message, on the recorder's clock. Red blocks are gaps longer than 1.5× the normal period. Click a row to plot that topic; click anywhere to move the time cursor. Drag sideways to zoom into a time window, scroll to zoom in and out, shift+scroll to pan, double-click to reset. All time plots in every tab share the same zoom.
      </p>
      <Timeline a={a} t={t} onSeek={onSeek} selected={selected} onSelect={setSelected} />
      <div class="controls">
        <label>
          Topic{" "}
          <select value={selected} onChange={(e) => setSelected((e.target as HTMLSelectElement).value)}>
            {a.topics
              .filter((x) => x.count > 0)
              .map((x) => (
                <option value={x.topic}>{x.topic}</option>
              ))}
          </select>
        </label>
      </div>
      {info && <TopicPlots key={`${a.id}${info.topic}`} a={a} info={info} t={t} onSeek={onSeek} />}
    </div>
  );
}
