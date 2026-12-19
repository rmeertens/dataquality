import { useEffect, useRef } from "preact/hooks";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { getZoom, setZoom, subscribeZoom, useZoom, wheelZoom } from "./zoom";

export interface PlotSeries {
  label: string;
  color: string;
  points?: boolean;
}

interface Props {
  title: string;
  x: ArrayLike<number>;
  ys: ArrayLike<number>[];
  series: PlotSeries[];
  yLabel: string;
  height?: number;
  cursor?: number;
  onSeek?: (t: number) => void;
  xRange?: [number, number];
}

const AXIS = { stroke: "#9aa4b2", grid: { stroke: "#2a3140", width: 1 }, ticks: { stroke: "#2a3140" } };

export function Plot({ title, x, ys, series, yLabel, height = 200, cursor, onSeek, xRange }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | undefined>(undefined);
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;
  const zoom = useZoom();
  const zoomable = xRange != undefined;

  useEffect(() => {
    const el = host.current!;
    let dragged = false;
    const opts: uPlot.Options = {
      title,
      width: el.clientWidth || 600,
      height,
      scales: { x: { time: false, range: xRange ? () => getZoom() ?? xRange : undefined } },
      axes: [
        { ...AXIS, label: "time since start (s)", labelSize: 18, size: 30 },
        { ...AXIS, label: yLabel, labelSize: 18, size: 60 },
      ],
      series: [
        {},
        ...series.map((s) => ({
          label: s.label,
          stroke: s.color,
          width: 1,
          paths: s.points ? () => null : undefined,
          points: { show: s.points ? true : false, size: 3, fill: s.color, stroke: s.color },
        })),
      ],
      legend: { live: false },
      cursor: { drag: { x: true, y: false, setScale: !zoomable } },
      hooks: {
        setSelect: [
          (u) => {
            if (!zoomable || u.select.width < 4) return;
            const min = u.posToVal(u.select.left, "x");
            const max = u.posToVal(u.select.left + u.select.width, "x");
            dragged = true;
            u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
            setZoom([min, max]);
          },
        ],
        draw: [
          (u) => {
            const c = cursorRef.current;
            if (c == undefined) return;
            const px = u.valToPos(c, "x", true);
            if (px < u.bbox.left || px > u.bbox.left + u.bbox.width) return;
            u.ctx.save();
            u.ctx.strokeStyle = "#ffffff";
            u.ctx.globalAlpha = 0.6;
            u.ctx.beginPath();
            u.ctx.moveTo(px, u.bbox.top);
            u.ctx.lineTo(px, u.bbox.top + u.bbox.height);
            u.ctx.stroke();
            u.ctx.restore();
          },
        ],
      },
    };
    const u = new uPlot(opts, [Array.from(x), ...ys.map((y) => Array.from(y))] as uPlot.AlignedData, el);
    plot.current = u;
    const click = (e: MouseEvent) => {
      if (dragged) {
        dragged = false;
        return;
      }
      if (!onSeek) return;
      const rect = u.over.getBoundingClientRect();
      onSeek(u.posToVal(e.clientX - rect.left, "x"));
    };
    u.over.addEventListener("click", click);
    const rescale = () => {
      const z = getZoom() ?? xRange;
      if (z) u.setScale("x", { min: z[0], max: z[1] });
    };
    let unsub = () => {};
    if (zoomable) {
      unsub = subscribeZoom(rescale);
      u.over.addEventListener("wheel", (e) => wheelZoom(e, xRange!, u.posToVal(e.clientX - u.over.getBoundingClientRect().left, "x")), { passive: false });
      u.over.addEventListener("dblclick", () => setZoom(undefined));
    }
    const ro = new ResizeObserver(() => u.setSize({ width: el.clientWidth, height }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      unsub();
      u.destroy();
    };
  }, [x, ys.length, ...ys, title]);

  useEffect(() => {
    plot.current?.redraw(false);
  }, [cursor]);

  return (
    <div class="plot">
      {zoomable && zoom && (
        <button class="reset-zoom" onClick={() => setZoom(undefined)}>
          Reset zoom
        </button>
      )}
      <div ref={host} />
    </div>
  );
}
