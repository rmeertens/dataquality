import { useEffect, useRef, useState } from "preact/hooks";
import { analyze, type Analysis } from "./analysis/scan";
import { fmt } from "./analysis/stats";
import { openMcap } from "./mcap/reader";
import { setZoom } from "./ui/zoom";
import { EXAMPLES } from "./ui/examples";
import { Cameras } from "./ui/Cameras";
import { Frames } from "./ui/Frames";
import { Ground } from "./ui/Ground";
import { Lidar } from "./ui/Lidar";
import { MetricList } from "./ui/MetricList";
import { TALK_URL } from "./ui/metrics";
import { Overlay } from "./ui/Overlay";
import { allChecks, Summary } from "./ui/Summary";
import { Timing } from "./ui/Timing";
import { Trajectory } from "./ui/Trajectory";

const TABS: [id: string, name: string][] = [
  ["checks", "Automatic checks"],
  ["timing", "Timing"],
  ["cameras", "Cameras"],
  ["overlay", "LiDAR on camera"],
  ["ground", "Ground projection"],
  ["lidar", "LiDAR 3D"],
  ["frames", "Frames"],
  ["trajectory", "Trajectory"],
  ["metrics", "Metric list"],
];
const TAB_NAMES = Object.fromEntries(TABS);

interface Progress {
  name: string;
  fraction: number;
  label: string;
}

export function App() {
  const [runs, setRuns] = useState<Analysis[]>([]);
  const [active, setActive] = useState(0);
  const [tab, setTab] = useState("checks");
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState<Progress>();
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const a = runs[active];
  useEffect(() => setZoom(undefined), [a?.id]);

  const load = async (files: { blob: Blob; name: string }[]) => {
    setError("");
    const loaded: Analysis[] = [];
    for (const f of files) {
      try {
        setProgress({ name: f.name, fraction: 0, label: "Opening" });
        const source = await openMcap(f.blob, f.name);
        let last = 0;
        const result = await analyze(source, (fraction, label) => {
          const now = performance.now();
          if (now - last < 80) return;
          last = now;
          setProgress({ name: f.name, fraction, label });
        });
        loaded.push(result);
      } catch (err: any) {
        console.error(err);
        setError(`${f.name}: ${err?.message ?? err}`);
      }
    }
    setProgress(undefined);
    if (loaded.length === 0) return;
    setRuns((prev) => {
      // Consecutive runs are compared in order of recording time.
      const next = [...prev, ...loaded].sort((x, y) => x.t0Sec - y.t0Sec);
      setActive(next.indexOf(loaded[0]!));
      return next;
    });
    setT(0);
    setTab("checks");
  };

  const loadFiles = (list: FileList | null | undefined) => {
    const files = [...(list ?? [])].map((f) => ({ blob: f as Blob, name: f.name }));
    if (files.length) void load(files);
  };

  const loadUrl = async (url: string, name: string) => {
    try {
      setError("");
      setProgress({ name, fraction: 0, label: "Downloading" });
      const res = await fetch(url);
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get("content-length")) || 0;
      const parts: Uint8Array<ArrayBuffer>[] = [];
      let got = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value as Uint8Array<ArrayBuffer>);
        got += value.byteLength;
        setProgress({ name, fraction: total ? got / total : 0, label: `Downloading (${fmt.bytes(got)}${total ? ` of ${fmt.bytes(total)}` : ""})` });
      }
      await load([{ blob: new Blob(parts), name }]);
    } catch (err: any) {
      setProgress(undefined);
      setError(`Could not load ${name}: ${err?.message ?? err}`);
    }
  };

  useEffect(() => {
    // ?url=https://.../file.mcap opens a remote recording directly (the server must allow CORS).
    const url = new URLSearchParams(location.search).get("url");
    if (url) void loadUrl(url, decodeURIComponent(url.split("/").pop()!.split("?")[0]!) || "remote.mcap");
  }, []);

  useEffect(() => {
    const over = (e: DragEvent) => {
      e.preventDefault();
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (e.relatedTarget == null) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      loadFiles(e.dataTransfer?.files);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);

  useEffect(() => {
    if (!playing || !a) return;
    let last = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      setT((prev) => {
        const next = prev + dt;
        if (next >= a.duration) {
          setPlaying(false);
          return a.duration;
        }
        return next;
      });
    }, 100);
    return () => clearInterval(id);
  }, [playing, a]);

  const seek = (time: number) => a && setT(Math.max(0, Math.min(a.duration, time)));
  const picker = <input ref={input} type="file" accept=".mcap" multiple hidden onChange={(e) => loadFiles((e.target as HTMLInputElement).files)} />;
  const overlay = (
    <>
      {dragging && <div class="dropping">Drop MCAP files to check them</div>}
      {progress && (
        <div class="progress">
          <div class="progress-box">
            <div>
              {progress.label} <b>{progress.name}</b>
            </div>
            <div class="bar">
              <div style={{ width: `${Math.round(progress.fraction * 100)}%` }} />
            </div>
          </div>
        </div>
      )}
    </>
  );

  if (!a) {
    return (
      <div class="landing">
        {picker}
        {overlay}
        <h1>MCAP data quality</h1>
        <p class="lead">
          Drop a robot recording and get the checks from{" "}
          <a href={TALK_URL} target="_blank" rel="noreferrer">
            Calibrate good times!
          </a>{" "}
          : rates, timestamps, calibration, coordinate frames, cameras, LiDAR and run continuity.
        </p>
        <div class="dropzone" onClick={() => input.current?.click()}>
          <div class="dz-big">Drop .mcap files here</div>
          <div>or click to choose. Several files are treated as consecutive runs.</div>
          <div class="dz-small">Files are read in your browser and never uploaded.</div>
        </div>
        {error && <p class="error">{error}</p>}
        <h2>Or try an open recording</h2>
        <div class="examples">
          {EXAMPLES.map((e) => (
            <button class="example" onClick={() => loadUrl(e.url.startsWith("http") ? e.url : import.meta.env.BASE_URL + e.url, e.file)}>
              <span class="ex-robot">{e.robot}</span>
              <span class="ex-title">{e.title}</span>
              <span class="ex-desc">{e.sensors}</span>
              <span class="ex-meta">
                {e.size} · {e.license} ·{" "}
                <a href={e.source} target="_blank" rel="noreferrer" onClick={(ev) => ev.stopPropagation()}>
                  source
                </a>
              </span>
            </button>
          ))}
        </div>
        <h2>What is checked</h2>
        <MetricList />
      </div>
    );
  }

  const checks = allChecks(a, runs);
  const fails = checks.filter((c) => c.status === "fail").length;
  const warns = checks.filter((c) => c.status === "warn").length;
  return (
    <div class="app">
      {picker}
      {overlay}
      <header>
        <div class="files">
          <span class="brand">MCAP data quality</span>
          {runs.map((r, i) => (
            <button
              class={`file ${i === active ? "active" : ""}`}
              onClick={() => {
                setActive(i);
                setT(0);
                setPlaying(false);
              }}
            >
              {r.name}
              <span
                class="close"
                title="Close this file"
                onClick={(e) => {
                  e.stopPropagation();
                  setRuns(runs.filter((x) => x !== r));
                  setActive(0);
                  setT(0);
                }}
              >
                ×
              </span>
            </button>
          ))}
          <button onClick={() => input.current?.click()}>+ Add file</button>
          <div class="spacer" />
          <span class="meta">
            {fmt.bytes(a.size)} · {fmt.ms(a.duration)} · {a.topics.length} topics · {new Date(a.t0Sec * 1000).toISOString().replace("T", " ").slice(0, 19)} UTC · checked in {fmt.ms(a.scanMs / 1000)}
          </span>
        </div>
        <nav>
          {TABS.map(([id, name]) => (
            <button class={tab === id ? "active" : ""} onClick={() => setTab(id)}>
              {name}
              {id === "checks" && fails > 0 && <span class="pill fail">{fails}</span>}
              {id === "checks" && warns > 0 && <span class="pill warn">{warns}</span>}
            </button>
          ))}
        </nav>
        {tab !== "checks" && tab !== "metrics" && (
          <div class="timebar">
            <button onClick={() => setPlaying(!playing)}>{playing ? "Pause" : "Play"}</button>
            <input type="range" min="0" max={a.duration} step="0.01" value={t} onInput={(e) => setT(Number((e.target as HTMLInputElement).value))} />
            <span class="val">
              {t.toFixed(2)} / {a.duration.toFixed(2)} s
            </span>
          </div>
        )}
      </header>
      {error && <p class="error pad">{error}</p>}
      <main key={a.id}>
        {tab === "checks" && <Summary a={a} runs={runs} onSeek={seek} onTab={setTab} tabNames={TAB_NAMES} />}
        {tab === "timing" && <Timing a={a} t={t} onSeek={seek} />}
        {tab === "cameras" && <Cameras a={a} t={t} onSeek={seek} />}
        {tab === "overlay" && <Overlay a={a} t={t} />}
        {tab === "ground" && <Ground a={a} t={t} />}
        {tab === "lidar" && <Lidar a={a} t={t} onSeek={seek} />}
        {tab === "frames" && <Frames a={a} t={t} />}
        {tab === "trajectory" && <Trajectory a={a} runs={runs} t={t} onSeek={seek} />}
        {tab === "metrics" && (
          <div class="pad">
            <MetricList />
          </div>
        )}
      </main>
    </div>
  );
}
