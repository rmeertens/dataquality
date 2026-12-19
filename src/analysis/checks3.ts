/** Third batch of checks: stamp resolution, rate over time, stereo, naming conventions, datasets for learning. */
import { Vector3 } from "three";
import type { Analysis, TopicInfo } from "./scan";
import { fmt, median, rateStats, timeBase } from "./stats";
import { matchCamInfo, worst, type Check, type Row, type Status } from "./checks";

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const isSensor = (t: TopicInfo) => t.kind === "image" || t.kind === "video" || t.kind === "cloud" || t.kind === "imu" || t.kind === "gps";
const statusOf = (rows: Row[], fallback: Status = "pass") => worst(rows.map((r) => r.status), fallback);
const photo = (t: TopicInfo) => !/depth|disparity|projected|label|mask|segment|thermal/i.test(t.topic);

const NOMINAL = [1, 2, 4, 5, 8, 10, 12.5, 15, 20, 24, 25, 30, 40, 50, 60, 90, 100, 120, 125, 200, 240, 250, 400, 500, 800, 1000];

function rate(a: Analysis, out: Check[]): void {
  // Rate over time: does the topic hold its rate in every part of the recording?
  {
    const rows: Row[] = [];
    let considered = 0;
    const win = Math.max(1, a.duration / 40);
    for (const t of a.topics) {
      if (t.count < 40) continue;
      const r = rateStats(t);
      if (!r.periodic || !(r.medianPeriod > 0) || win / r.medianPeriod < 5) continue;
      considered++;
      const time = timeBase(t).times;
      const first = time[0]!;
      const span = time[t.count - 1]! - first;
      const bins = Math.floor(span / win);
      if (bins < 4) continue;
      const counts = new Uint32Array(bins);
      for (let i = 0; i < t.count; i++) {
        const b = Math.floor((time[i]! - first) / win);
        if (b >= 0 && b < bins) counts[b]!++;
      }
      const expected = win / r.medianPeriod;
      let low = 0;
      let worstBin = 0;
      for (let b = 0; b < bins; b++) {
        if (counts[b]! < 0.8 * expected) low++;
        if (counts[b]! < counts[worstBin]!) worstBin = b;
      }
      // Sustained drift: compare the first and last third.
      const third = Math.floor(bins / 3);
      const mean = (from: number, to: number) => counts.subarray(from, to).reduce((s, c) => s + c, 0) / Math.max(1, to - from);
      const trend = third > 0 ? mean(bins - third, bins) / Math.max(1e-9, mean(0, third)) : 1;
      const slow = low / bins > 0.1;
      const drift = Math.abs(trend - 1) > 0.1;
      if (slow || drift) {
        const at = first + worstBin * win;
        rows.push({
          status: "warn",
          topic: t.topic,
          t: at,
          cells: [t.topic, fmt.hz(1 / r.medianPeriod), fmt.hz(counts[worstBin]! / win), fmt.t(at), [slow && `below 80% of its rate for ${fmt.pct(low / bins)} of the recording`, drift && `rate ${trend < 1 ? "falls" : "rises"} by ${fmt.pct(Math.abs(trend - 1))} from start to end`].filter(Boolean).join("; ")],
        });
      }
    }
    out.push({
      id: "rate.overtime",
      category: "rate",
      title: "Each topic holds its rate for the whole recording",
      status: considered === 0 ? "info" : statusOf(rows),
      summary: considered === 0 ? "Needs periodic topics." : rows.length ? `${plural(rows.length, "topic")} run slow for part of the recording or change rate over time: thermal throttling, a filling disk or a saturated link.` : `All ${considered} periodic topics keep their rate from start to end.`,
      columns: ["Topic", "Usual rate", "Slowest window", "At", "Finding"],
      rows,
      notes: [`Counts messages in windows of ${fmt.n(win, 1)} s.`],
      tab: "timing",
    });
  }
  // Achieved vs nominal rate.
  {
    const rows: Row[] = [];
    for (const t of a.topics) {
      if (!isSensor(t) || t.count < 20) continue;
      const r = rateStats(t);
      if (!r.periodic || !(r.medianPeriod > 0)) continue;
      const hz = 1 / r.medianPeriod;
      const nominal = NOMINAL.reduce((best, n) => (Math.abs(Math.log(n / hz)) < Math.abs(Math.log(best / hz)) ? n : best));
      const off = hz / nominal - 1;
      const mean = (t.count - 1) / Math.max(1e-9, timeBase(t).times[t.count - 1]! - timeBase(t).times[0]!);
      const short = mean / nominal - 1;
      const bad = Math.abs(off) <= 0.03 && short < -0.08;
      rows.push({ status: bad ? "warn" : Math.abs(off) > 0.03 ? "info" : "pass", topic: t.topic, cells: [t.topic, fmt.hz(nominal), fmt.hz(hz), fmt.hz(mean), bad ? `delivers ${fmt.pct(-short)} fewer messages than a ${nominal} Hz sensor should` : Math.abs(off) > 0.03 ? "not a common sensor rate: is this the rate you configured?" : ""] });
    }
    out.push({
      id: "rate.nominal",
      category: "rate",
      title: "Sensors deliver the rate they were configured for",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No periodic sensor topics." : rows.some((r) => r.status === "warn") ? `${plural(rows.filter((r) => r.status === "warn").length, "sensor")} deliver clearly fewer messages than their nominal rate.` : `${rows.filter((r) => r.status === "pass").length} of ${plural(rows.length, "sensor")} run at a standard rate and achieve it on average.`,
      columns: ["Topic", "Nearest standard rate", "Typical rate", "Average over the file", "Note"],
      rows,
      tab: "timing",
    });
  }
  // Stereo / multi-camera frame pairing.
  {
    const rows: Row[] = [];
    const cams = a.topics.filter((t) => (t.kind === "image" || t.kind === "video") && t.count > 5);
    for (const l of cams) {
      if (!/left/i.test(l.topic)) continue;
      const want = l.topic.replace(/left/i, (m) => (m === "LEFT" ? "RIGHT" : m[0] === "L" ? "Right" : "right"));
      const r = cams.find((c) => c.topic === want);
      if (!r) continue;
      const tl = timeBase(l).times;
      const tr = timeBase(r).times;
      let j = 0;
      let matched = 0;
      const offs: number[] = [];
      const period = rateStats(l).medianPeriod;
      for (let i = 0; i < tl.length; i++) {
        while (j < tr.length - 1 && Math.abs(tr[j + 1]! - tl[i]!) <= Math.abs(tr[j]! - tl[i]!)) j++;
        const d = tr[j]! - tl[i]!;
        if (Math.abs(d) < 0.5 * period) {
          matched++;
          offs.push(Math.abs(d));
        }
      }
      const unpaired = tl.length - matched + Math.max(0, tr.length - matched);
      const off = offs.length ? median(Float64Array.from(offs)) : NaN;
      const exact = off < 1e-4;
      const bad = unpaired > Math.max(2, 0.02 * tl.length);
      rows.push({
        status: bad ? "warn" : !exact && off > 0.005 ? "info" : "pass",
        topic: l.topic,
        cells: [`${l.topic} ↔ ${r.topic}`, `${l.count} / ${r.count}`, unpaired, fmt.ms(off), bad ? "frames without a partner: one side drops" : exact ? "identical stamps: hardware-triggered pair" : off > 0.005 ? "left and right are exposed at different moments: fine for surround cameras, wrong for a stereo pair" : "close, but not triggered together"],
      });
    }
    out.push({
      id: "rate.stereo",
      category: "rate",
      title: "Left and right cameras fire together",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No left/right camera pair found by name." : rows.some((r) => r.status === "warn") ? "Some left/right pairs are not captured at the same instant, or lose frames on one side." : `${plural(rows.length, "left/right pair")} with a partner for every frame.`,
      columns: ["Pair", "Frames", "Unpaired frames", "Typical stamp difference", "Verdict"],
      rows,
      tab: "timing",
    });
  }
}

/** Every period identical to within 100 ns: stamps counted out rather than read from a clock. */
function regular(t: TopicInfo): boolean {
  if (t.count < 20) return false;
  let same = 0;
  for (let i = 2; i < t.count; i++) if (Math.abs(t.stamp[i]! - t.stamp[i - 1]! - (t.stamp[i - 1]! - t.stamp[i - 2]!)) < 1e-7) same++;
  return same / (t.count - 2) > 0.98;
}

function time(a: Analysis, out: Check[]): void {
  // Stamp resolution.
  {
    const rows: Row[] = [];
    let considered = 0;
    for (const t of a.topics) {
      if (!t.hasStamp || t.count < 20 || !isSensor(t)) continue;
      considered++;
      if (regular(t)) continue;
      // The stamps are relative to the file start, so look at differences between them.
      let res = "";
      for (const [step, name] of [[1, "whole seconds"], [0.1, "0.1 s"], [0.01, "10 ms"], [0.001, "1 ms"]] as const) {
        let on = 0;
        let n = 0;
        for (let i = 1; i < t.count && n < 2000; i++, n++) {
          const d = (t.stamp[i]! - t.stamp[i - 1]!) / step;
          if (Math.abs(d - Math.round(d)) < 1e-4) on++;
        }
        if (n > 0 && on / n > 0.98) {
          res = name;
          break;
        }
      }
      if (!res) continue;
      const period = rateStats(t).medianPeriod;
      const stepSec = res === "whole seconds" ? 1 : res === "0.1 s" ? 0.1 : res === "10 ms" ? 0.01 : 0.001;
      // A period that is itself a whole number of steps is a trigger grid, not rounding.
      const ratio = period / stepSec;
      if (Math.abs(ratio - Math.round(ratio)) < 1e-3) continue;
      const coarse = stepSec >= 0.2 * period;
      rows.push({ status: coarse ? "warn" : "info", topic: t.topic, cells: [t.topic, res, fmt.ms(period), coarse ? "too coarse for this rate: the stamp was rounded, or is a counter rather than a clock" : "millisecond stamps: fine for most uses, too coarse for LiDAR de-skew or visual-inertial fusion"] });
    }
    out.push({
      id: "time.resolution",
      category: "time",
      title: "Timestamps have enough resolution",
      status: considered === 0 ? "info" : statusOf(rows),
      summary: considered === 0 ? "No stamped sensor topics." : rows.some((r) => r.status === "warn") ? `Stamps on ${plural(rows.filter((r) => r.status === "warn").length, "topic")} are rounded so coarsely that they cannot order or align the data.` : rows.length ? `${plural(rows.length, "topic")} are stamped in whole milliseconds; the rest finer.` : "Stamps are finer than a millisecond on every sensor.",
      columns: ["Topic", "Stamps are multiples of", "Message period", "Note"],
      rows,
    });
  }
  // Too-perfect stamps: synthesised rather than measured.
  {
    const rows: Row[] = [];
    for (const t of a.topics) {
      if (!t.hasStamp || t.count < 50 || !isSensor(t)) continue;
      const r = rateStats(t);
      if (!r.periodic) continue;
      if (regular(t)) rows.push({ status: "info", topic: t.topic, cells: [t.topic, fmt.ms(r.medianPeriod), "every period is identical to within 100 ns: stamps are generated from a counter (simulation, hardware trigger, or rewritten after the fact)"] });
    }
    out.push({
      id: "time.synthetic",
      category: "time",
      title: "Timestamps are measured, not generated",
      status: "info",
      summary: rows.length ? `${plural(rows.length, "topic")} have perfectly regular stamps. Fine for simulation or hardware triggering; for anything else it hides the real timing.` : "No topic has suspiciously perfect stamps.",
      columns: ["Topic", "Period", "Finding"],
      rows,
    });
  }
}

function calib(a: Analysis, out: Check[]): void {
  // Internal consistency of camera info.
  {
    const rows: Row[] = [];
    for (const ci of a.topics) {
      const c = ci.caminfo?.first;
      if (!c) continue;
      const problems: string[] = [];
      const model = c.model.toLowerCase();
      const need: Record<string, number[]> = { plumb_bob: [5], rational_polynomial: [8], equidistant: [4], fisheye: [4], kannala_brandt: [4] };
      if (model && need[model] && c.D.length && !need[model]!.includes(c.D.length) && !(model === "plumb_bob" && c.D.length === 4)) problems.push(`model "${c.model}" expects ${need[model]![0]} distortion coefficients, found ${c.D.length}`);
      if (!model && c.D.some((d) => d !== 0)) problems.push("distortion coefficients without a model name");
      if (c.D.some((d) => !Number.isFinite(d)) || c.K.some((d) => !Number.isFinite(d))) problems.push("NaN in the calibration");
      if (c.D.length && Math.abs(c.D[0]!) > 5) problems.push(`first distortion coefficient is ${c.D[0]!.toFixed(1)}: implausibly large`);
      const fx = c.K[0] ?? 0;
      const px = c.P[0] ?? 0;
      if (fx > 0 && c.P.length >= 12 && c.P.every((v) => v === 0)) problems.push("projection matrix P is all zero: rectification will fail");
      else if (fx > 0 && px > 0 && (px / fx < 0.3 || px / fx > 3)) problems.push(`P and K disagree on the focal length (${px.toFixed(0)} vs ${fx.toFixed(0)})`);
      if (c.R.length === 9) {
        const det = c.R[0]! * (c.R[4]! * c.R[8]! - c.R[5]! * c.R[7]!) - c.R[1]! * (c.R[3]! * c.R[8]! - c.R[5]! * c.R[6]!) + c.R[2]! * (c.R[3]! * c.R[7]! - c.R[4]! * c.R[6]!);
        if (c.R.some((v) => v !== 0) && Math.abs(det - 1) > 0.01) problems.push(`rectification matrix R is not a rotation (det ${det.toFixed(2)})`);
      }
      if (fx > 0 && (c.K[1] ?? 0) !== 0 && Math.abs(c.K[1]!) > 0.01 * fx) problems.push("large skew term in K");
      if (!c.frameId) problems.push("empty frame_id");
      rows.push({ status: problems.length ? "warn" : "pass", topic: ci.topic, cells: [ci.topic, c.model || "–", c.D.length, problems.join("; ")] });
    }
    out.push({
      id: "calib.consistent",
      category: "calib",
      title: "Camera info is internally consistent",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No camera info topics." : rows.some((r) => r.status === "warn") ? `${plural(rows.filter((r) => r.status === "warn").length, "camera info topic")} contradict themselves (model vs coefficients, K vs P, R).` : `K, D, R and P agree on ${plural(rows.length, "camera info topic")}.`,
      columns: ["Camera info", "Model", "Coefficients", "Findings"],
      rows,
    });
  }
  // Stereo geometry.
  {
    const rows: Row[] = [];
    const infos = a.topics.filter((t) => t.caminfo);
    for (const l of infos) {
      if (!/left/i.test(l.topic)) continue;
      const r = infos.find((c) => c.topic === l.topic.replace(/left/i, "right"));
      if (!r) continue;
      const cl = l.caminfo!.first;
      const cr = r.caminfo!.first;
      const problems: string[] = [];
      if (cl.width !== cr.width || cl.height !== cr.height) problems.push(`resolutions differ (${cl.width}×${cl.height} vs ${cr.width}×${cr.height})`);
      const fl = cl.K[0] ?? 0;
      const fr = cr.K[0] ?? 0;
      if (fl > 0 && fr > 0 && Math.abs(fl / fr - 1) > 0.05) problems.push(`focal lengths differ by ${fmt.pct(Math.abs(fl / fr - 1))}`);
      let baseline = NaN;
      let how = "";
      // P[3] = -fx * baseline on the right camera of a rectified pair.
      if (cr.P.length >= 4 && cr.P[0]! > 0 && cr.P[3]! !== 0) {
        baseline = Math.abs(cr.P[3]! / cr.P[0]!);
        how = "from P";
      } else if (cl.frameId && cr.frameId && cl.frameId !== cr.frameId && a.tf.has(cl.frameId) && a.tf.has(cr.frameId)) {
        const m = a.tf.lookup(cl.frameId, cr.frameId, a.duration / 2);
        // Cameras looking in different directions are a surround rig, not a stereo pair.
        if (m && m.elements[10]! < 0.97 && !/stereo/i.test(l.topic)) continue;
        if (m) {
          const p = new Vector3().setFromMatrixPosition(m);
          baseline = p.length();
          how = "from TF";
          if (baseline > 0 && Math.abs(p.x) / baseline < 0.9) problems.push("the right camera is not along the left camera's x axis");
        }
      }
      if (Number.isNaN(baseline) && !/stereo/i.test(l.topic) && cl.frameId !== cr.frameId) continue;
      if (Number.isNaN(baseline)) problems.push("no baseline: neither P nor TF relates the two cameras");
      else if (baseline < 0.01 || baseline > 3) problems.push(`baseline of ${fmt.m(baseline)} is implausible`);
      if (cl.frameId && cl.frameId === cr.frameId && !(cr.P[3]! !== 0)) problems.push("both cameras use the same frame_id");
      rows.push({ status: problems.length ? "warn" : "pass", topic: l.topic, cells: [`${l.topic} ↔ ${r.topic}`, Number.isNaN(baseline) ? "–" : `${fmt.m(baseline)} (${how})`, problems.join("; ")] });
    }
    out.push({
      id: "calib.stereo",
      category: "calib",
      title: "Stereo pairs have a baseline and matching intrinsics",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No left/right camera info pair found by name." : rows.some((r) => r.status === "warn") ? "Some stereo pairs lack a usable baseline or have mismatched intrinsics." : `${plural(rows.length, "stereo pair")} with a plausible baseline.`,
      columns: ["Pair", "Baseline", "Findings"],
      rows,
      tab: "cameras",
    });
  }
}

function coords(a: Analysis, out: Check[]): void {
  const rows: Row[] = [];
  const frames = new Map<string, string[]>();
  for (const t of a.topics) {
    if (t.count === 0) continue;
    if (isSensor(t) && t.hasStamp && !t.frameId) rows.push({ status: "warn", topic: t.topic, cells: [t.topic, "(empty)", "sensor data without a frame_id cannot be placed on the robot"] });
    if (t.frameId) frames.set(t.frameId, [...(frames.get(t.frameId) ?? []), t.topic]);
  }
  const all = new Set<string>([...frames.keys()]);
  for (const [child, e] of a.tf.edges) {
    all.add(child);
    all.add(e.parent);
  }
  for (const f of all) {
    if (f.startsWith("/")) rows.push({ status: "warn", cells: [frames.get(f)?.join(", ") ?? "TF", f, "leading slash: tf2 rejects this frame name"] });
    else if (/\s/.test(f)) rows.push({ status: "warn", cells: [frames.get(f)?.join(", ") ?? "TF", f, "whitespace in the frame name"] });
  }
  const lower = new Map<string, string>();
  for (const f of all) {
    const k = f.replace(/^\//, "").toLowerCase();
    const other = lower.get(k);
    if (other && other !== f) rows.push({ status: "warn", cells: ["–", `${other} / ${f}`, "two frame names that differ only in case or a leading slash: probably meant to be one"] });
    lower.set(k, f);
  }
  // Different kinds of sensor sharing one frame.
  for (const [f, topics] of frames) {
    const kinds = new Set(topics.map((t) => a.byTopic.get(t)!.kind).filter((k) => k === "image" || k === "cloud" || k === "imu" || k === "gps"));
    if (kinds.size > 1 && !a.tf.has(f)) rows.push({ status: "info", cells: [topics.join(", "), f, `${[...kinds].join(" and ")} share one frame that is not in the transform tree`] });
  }
  out.push({
    id: "coords.frames",
    category: "coords",
    title: "Frame names are valid and unambiguous",
    status: all.size === 0 ? "info" : statusOf(rows),
    summary: all.size === 0 ? "No frame ids in the file." : rows.some((r) => r.status === "warn") ? `${plural(rows.filter((r) => r.status === "warn").length, "problem")} with frame names.` : `${plural(all.size, "frame name")}, all well-formed.`,
    columns: ["Topic", "Frame", "Finding"],
    rows,
    tab: "frames",
  });
}

function cameras(a: Analysis, out: Check[]): void {
  const cams = a.topics.filter((t) => t.kind === "image" && t.image && t.image.samples.length >= 4);
  // Two cameras showing the same picture.
  {
    const rows: Row[] = [];
    for (let i = 0; i < cams.length; i++)
      for (let j = i + 1; j < cams.length; j++) {
        const x = cams[i]!.image!.samples;
        const y = cams[j]!.image!.samples;
        const n = Math.min(x.length, y.length);
        if (x.length !== y.length) continue;
        let same = 0;
        let varied = false;
        for (let k = 0; k < n; k++) {
          if (Math.abs(x[k]!.mean - y[k]!.mean) < 0.05 && Math.abs(x[k]!.sharpness - y[k]!.sharpness) <= 1e-3 * Math.max(1, x[k]!.sharpness) && Math.abs(x[k]!.contrast - y[k]!.contrast) < 0.5) same++;
          if (k > 0 && Math.abs(x[k]!.mean - x[0]!.mean) > 0.5) varied = true;
        }
        if (same === n && varied) rows.push({ status: "warn", cells: [cams[i]!.topic, cams[j]!.topic, `${n} sampled frames are pixel-for-pixel alike: one stream is recorded twice, or two drivers open the same device`] });
      }
    out.push({
      id: "camera.twins",
      category: "camera",
      title: "Every camera shows its own picture",
      status: cams.length < 2 ? "info" : statusOf(rows),
      summary: cams.length < 2 ? "Needs two or more cameras." : rows.length ? `${plural(rows.length, "pair")} of cameras deliver identical images.` : `${cams.length} cameras, no two with the same content.`,
      columns: ["Camera", "Same as", "Finding"],
      rows,
      tab: "cameras",
    });
  }
  // Exposure hunting / flicker and focus compared with siblings.
  {
    const rows: Row[] = [];
    const focus: Row[] = [];
    const sharp = new Map<TopicInfo, number>();
    for (const cam of cams) {
      if (!photo(cam)) continue;
      const s = cam.image!.samples;
      sharp.set(cam, median(Float64Array.from(s, (x) => x.sharpness)));
      let flips = 0;
      let big = 0;
      let at = NaN;
      for (let k = 1; k < s.length; k++) {
        const d = s[k]!.mean - s[k - 1]!.mean;
        if (Math.abs(d) > 45) {
          if (big === 0) at = s[k]!.t;
          big++;
          const prev = k > 1 ? s[k - 1]!.mean - s[k - 2]!.mean : 0;
          if (Math.abs(prev) > 45 && Math.sign(prev) !== Math.sign(d)) flips++;
        }
      }
      const bad = flips >= 3;
      rows.push({ status: bad ? "warn" : "pass", topic: cam.topic, t: bad ? at : undefined, cells: [cam.topic, big, flips, bad ? `brightness swings back and forth, first at ${fmt.t(at)}: auto-exposure hunting or mains flicker` : ""] });
    }
    out.push({
      id: "camera.flicker",
      category: "camera",
      title: "Exposure is steady from frame to frame",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No camera with enough sampled frames." : rows.some((r) => r.status === "warn") ? `${plural(rows.filter((r) => r.status === "warn").length, "camera")} change brightness abruptly and repeatedly.` : "No camera pumps its exposure up and down.",
      columns: ["Camera", "Large brightness steps", "Reversals", "Finding"],
      rows,
      tab: "cameras",
    });
    // Group by resolution: identical cameras should be equally sharp.
    const groups = new Map<string, TopicInfo[]>();
    for (const cam of sharp.keys()) {
      const key = `${[...cam.image!.sizes][0]}|${cam.image!.encoding}`;
      groups.set(key, [...(groups.get(key) ?? []), cam]);
    }
    for (const g of groups.values()) {
      if (g.length < 3) continue;
      const med = median(Float64Array.from(g, (c) => sharp.get(c)!));
      for (const c of g) {
        const ratio = sharp.get(c)! / Math.max(1e-9, med);
        focus.push({ status: ratio < 0.3 ? "warn" : "pass", topic: c.topic, cells: [c.topic, [...c.image!.sizes][0] ?? "?", fmt.n(sharp.get(c)!, 1), ratio < 0.3 ? `${fmt.pct(1 - ratio)} softer than identical cameras on the same robot: focus, dirt or condensation` : ""] });
      }
    }
    out.push({
      id: "camera.focus",
      category: "camera",
      title: "Identical cameras are equally sharp",
      status: focus.length ? statusOf(focus) : "info",
      summary: focus.length === 0 ? "Needs three or more cameras of the same resolution." : focus.some((r) => r.status === "warn") ? "One camera is far softer than its identical siblings." : `${focus.length} cameras of equal type are comparably sharp.`,
      columns: ["Camera", "Resolution", "Typical sharpness", "Finding"],
      rows: focus,
      tab: "cameras",
    });
  }
}

function lidar(a: Analysis, out: Check[]): void {
  const lidars = a.topics.filter((t) => t.kind === "cloud" && t.cloud && t.cloud.samples.length > 0 && !/event/i.test(t.topic));
  // Fields.
  {
    const rows: Row[] = [];
    for (const l of lidars) {
      const f = l.cloud!.fields;
      if (f.length === 0) continue;
      const has = (re: RegExp) => f.some((n) => re.test(n));
      const missing = [!has(/^(intensity|i|reflectivity)$/i) && "intensity", !has(/^(ring|channel|line|laser_id)$/i) && "ring", !has(/^(t|time|timestamp|time_stamp|offset_time|point_time|dt|timeoffset|time_offset)$/i) && "time"].filter(Boolean);
      rows.push({ status: "info", topic: l.topic, cells: [l.topic, f.join(", "), l.cloud!.organised ?? "–", missing.length ? `no ${missing.join(", ")}` : "intensity, ring and time all present"] });
    }
    out.push({
      id: "lidar.fields",
      category: "lidar",
      title: "What each LiDAR point carries",
      status: "info",
      summary: rows.length === 0 ? "No point clouds with a field list." : "Ring and per-point time are what LiDAR odometry and de-skewing need; check they survived your driver settings.",
      columns: ["LiDAR", "Fields", "Layout", "Missing"],
      rows,
    });
  }
  // Scan size vs rate: empty or half scans show up as bimodal point totals.
  {
    const rows: Row[] = [];
    for (const l of lidars) {
      if (l.count < 20) continue;
      const med = median(l.sizes);
      let half = 0;
      let dbl = 0;
      for (let i = 0; i < l.count; i++) {
        const r = l.sizes[i]! / med;
        if (r > 0.4 && r < 0.6) half++;
        if (r > 1.8 && r < 2.2) dbl++;
      }
      const bad = (half + dbl) / l.count > 0.03;
      rows.push({ status: bad ? "warn" : "pass", topic: l.topic, cells: [l.topic, fmt.bytes(Math.round(med)), half, dbl, bad ? "scans are split or merged: the driver does not cut exactly one revolution per message" : ""] });
    }
    out.push({
      id: "lidar.split",
      category: "lidar",
      title: "One message is one full sweep",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No LiDAR topic with enough scans." : rows.some((r) => r.status === "warn") ? "Some LiDAR messages hold half a sweep or two." : "Every LiDAR message has the size of one sweep.",
      columns: ["LiDAR", "Typical message", "Half-size messages", "Double-size messages", "Finding"],
      rows,
      tab: "lidar",
    });
  }
}

function nav(a: Analysis, out: Check[]): void {
  // IMU rate.
  {
    const rows: Row[] = [];
    const cams = a.topics.some((t) => t.kind === "image" || t.kind === "video" || t.kind === "cloud");
    for (const t of a.topics) {
      if (!t.imu || t.count < 20) continue;
      const hz = 1 / rateStats(t).medianPeriod;
      const low = hz < 90;
      rows.push({ status: low && cams ? "warn" : low ? "info" : "pass", topic: t.topic, cells: [t.topic, fmt.hz(hz), low ? "below 100 Hz: too slow to de-skew LiDAR or fuse with cameras" : ""] });
    }
    out.push({
      id: "nav.imurate",
      category: "nav",
      title: "The IMU is fast enough to fuse",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No IMU topic." : rows.some((r) => r.status !== "pass") ? "An IMU is logged at under 100 Hz." : `${plural(rows.length, "IMU")} at 100 Hz or more.`,
      columns: ["Topic", "Rate", "Note"],
      rows,
    });
  }
  // GNSS altitude jumps and frozen positions.
  {
    const rows: Row[] = [];
    for (const t of a.topics) {
      const g = t.gps;
      if (!g || g.t.length < 10) continue;
      const n = g.t.length;
      let frozen = 0;
      let longest = 0;
      let run = 0;
      let at = NaN;
      let jump = 0;
      let jumpAt = NaN;
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 0; i < n; i++) {
        const alt = g.lla[i * 3 + 2]!;
        if (Number.isFinite(alt)) {
          if (alt < lo) lo = alt;
          if (alt > hi) hi = alt;
        }
        if (i === 0) continue;
        const same = g.lla[i * 3] === g.lla[i * 3 - 3] && g.lla[i * 3 + 1] === g.lla[i * 3 - 2];
        if (same) {
          frozen++;
          run++;
          if (run > longest) {
            longest = run;
            at = g.t[i]!;
          }
        } else run = 0;
        const dz = Math.abs(alt - g.lla[i * 3 - 1]!);
        const dt = g.t[i]! - g.t[i - 1]!;
        if (Number.isFinite(dz) && dt > 0 && dz > 5 && dz / dt > 20 && dz > jump) {
          jump = dz;
          jumpAt = g.t[i]!;
        }
      }
      const problems: string[] = [];
      let status: Status = "pass";
      if (frozen / n > 0.5) {
        status = "warn";
        problems.push(`${fmt.pct(frozen / n)} of fixes repeat the previous position exactly (up to ${longest} in a row, around ${fmt.t(at)}): receiver output slower than the topic, or a stuck fix`);
      }
      if (jump > 0) {
        status = "warn";
        problems.push(`altitude jumps ${fmt.m(jump)} at ${fmt.t(jumpAt)}`);
      }
      if (lo === 0 && hi === 0) problems.push("altitude is always zero");
      rows.push({ status, topic: t.topic, t: jump ? jumpAt : undefined, cells: [t.topic, Number.isFinite(lo) ? `${fmt.n(lo, 1)} … ${fmt.n(hi, 1)} m` : "–", fmt.pct(frozen / n), problems.join("; ")] });
    }
    out.push({
      id: "nav.gpsfrozen",
      category: "nav",
      title: "GNSS positions keep updating",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No GNSS topic." : rows.some((r) => r.status === "warn") ? "Some GNSS topics repeat stale positions or jump in altitude." : "Positions change from fix to fix and altitude is continuous.",
      columns: ["Topic", "Altitude range", "Repeated fixes", "Findings"],
      rows,
      tab: "trajectory",
    });
  }
  // Does the robot stay on the ground? Height and tilt of the pose.
  {
    const rows: Row[] = [];
    for (const t of a.topics) {
      const p = t.pose;
      if (!p || p.t.length < 10 || /gripper|tool|wrist|hand|\/ee\b|end_eff|tcp|link|camera/i.test(t.topic)) continue;
      const n = p.t.length;
      let lo = Infinity;
      let hi = -Infinity;
      let zeroZ = true;
      let maxTilt = 0;
      let tiltAt = NaN;
      for (let i = 0; i < n; i++) {
        const z = p.xyz[i * 3 + 2]!;
        if (z !== 0) zeroZ = false;
        if (z < lo) lo = z;
        if (z > hi) hi = z;
        const x = p.q[i * 4]!;
        const y = p.q[i * 4 + 1]!;
        // z component of the body's up axis.
        const up = 1 - 2 * (x * x + y * y);
        const tilt = (Math.acos(Math.max(-1, Math.min(1, up))) * 180) / Math.PI;
        if (tilt > maxTilt) {
          maxTilt = tilt;
          tiltAt = p.t[i]!;
        }
      }
      const flipped = maxTilt > 120;
      rows.push({ status: flipped ? "warn" : "info", topic: t.topic, t: flipped ? tiltAt : undefined, cells: [t.topic, zeroZ ? "always 0 (2D pose)" : `${fmt.n(lo, 2)} … ${fmt.n(hi, 2)} m`, `${maxTilt.toFixed(0)}°`, flipped ? `upside down at ${fmt.t(tiltAt)}: the robot fell over, or the frame is z-down (NED) rather than z-up` : ""] });
    }
    out.push({
      id: "nav.attitude",
      category: "nav",
      title: "The robot stays upright",
      status: rows.length ? statusOf(rows, "pass") : "info",
      summary: rows.length === 0 ? "No pose or odometry topic." : rows.some((r) => r.status === "warn") ? "A pose topic reports the robot upside down." : "Height range and largest tilt per pose topic.",
      columns: ["Topic", "Height (z)", "Largest tilt from upright", "Finding"],
      rows,
      tab: "trajectory",
    });
  }
}

function robot(a: Analysis, out: Check[]): void {
  // Battery.
  {
    const rows: Row[] = [];
    for (const t of a.topics) {
      const b = t.battery;
      if (!b) continue;
      // percentage is 0..1 by the message definition, but many drivers send 0..100.
      const scale = Math.max(b.first, b.last, b.min) > 1.5 ? 1 : 100;
      const min = b.min * scale;
      const low = Number.isFinite(min) && min < 15;
      rows.push({ status: low ? "warn" : "pass", topic: t.topic, t: low ? b.minAt : undefined, cells: [t.topic, `${fmt.n(b.first * scale, 0)}% → ${fmt.n(b.last * scale, 0)}%`, `${fmt.n(min, 0)}%`, Number.isFinite(b.minVoltage) ? `${fmt.n(b.minVoltage, 1)} … ${fmt.n(b.maxVoltage, 1)} V` : "–", low ? "battery nearly empty: expect brown-outs and sensors dropping out" : ""] });
    }
    out.push({
      id: "robot.battery",
      category: "robot",
      title: "The battery lasts the run",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No sensor_msgs/BatteryState topic." : rows.some((r) => r.status === "warn") ? "The battery runs below 15% during the recording." : "Battery level stays above 15%.",
      columns: ["Topic", "Start → end", "Lowest", "Voltage", "Note"],
      rows,
    });
  }
  // Actions next to observations: what a learning dataset needs.
  {
    const isCmd = (t: TopicInfo) => /cmd|command|action|setpoint|target|control|joy|teleop|leader|reference/i.test(t.topic) || /Twist$|Joy$|JointTrajectory|JointJog|AckermannDrive/.test(t.schema);
    const cmds = a.topics.filter((t) => t.count > 0 && isCmd(t) && t.kind !== "image" && t.kind !== "cloud");
    const states = a.topics.filter((t) => t.count > 0 && (t.joints || t.pose) && !isCmd(t));
    const rows: Row[] = [];
    for (const c of cmds) {
      const r = rateStats(c);
      const late = c.log[0]! > Math.max(2, 0.1 * a.duration);
      const early = c.log[c.count - 1]! < a.duration - Math.max(2, 0.1 * a.duration);
      const sparse = c.count < 0.5 * a.duration;
      rows.push({
        status: "info",
        topic: c.topic,
        cells: [c.topic, c.schemaName, c.count, r.periodic ? fmt.hz(1 / r.medianPeriod) : "irregular", [late && `first at ${fmt.t(c.log[0]!)}`, early && `last at ${fmt.t(c.log[c.count - 1]!)}`, sparse && "less than one message every two seconds"].filter(Boolean).join("; ")],
      });
    }
    const noAction = cmds.length === 0 && states.length > 0;
    out.push({
      id: "robot.actions",
      category: "robot",
      title: "Commands are recorded next to the robot's state",
      status: cmds.length ? "pass" : "info",
      summary: noAction ? `State is logged (${states.slice(0, 3).map((t) => t.topic).join(", ")}) but no command, action or teleop topic: you can see what the robot did, not what it was asked to do.` : cmds.length ? `${plural(cmds.length, "command topic")} found by name or type.` : "No state or command topics.",
      columns: ["Topic", "Type", "Messages", "Rate", "Coverage"],
      rows,
    });
  }
}

function artifacts(a: Analysis, out: Check[]): void {
  const desc = a.topics.filter((t) => /robot_description|urdf/i.test(t.topic));
  const hasTf = a.tf.edges.size > 0;
  const joints = a.topics.some((t) => t.joints);
  const rows: Row[] = desc.map((t) => ({ status: "pass" as Status, topic: t.topic, cells: [t.topic, t.count, fmt.bytes(t.bytes)] }));
  const need = joints || hasTf;
  out.push({
    id: "artifacts.description",
    category: "artifacts",
    title: "The robot model is stored with the data",
    status: desc.length ? "pass" : need ? "info" : "info",
    summary: desc.length ? `Robot description found on ${desc.map((t) => t.topic).join(", ")}.` : joints ? "Joint states are logged but no /robot_description: the joint angles cannot be turned into poses without the right URDF version." : "No robot description topic in the file.",
    columns: ["Topic", "Messages", "Size"],
    rows,
  });
}

function file(a: Analysis, out: Check[]): void {
  // Topic naming.
  {
    const rows: Row[] = [];
    const seen = new Map<string, string>();
    for (const t of a.topics) {
      const n = t.topic;
      const problems: string[] = [];
      if (!n.startsWith("/")) problems.push("no leading slash");
      if (/\/\//.test(n)) problems.push("double slash");
      if (/\s/.test(n)) problems.push("whitespace");
      if (n.length > 1 && n.endsWith("/")) problems.push("trailing slash");
      if (/[^A-Za-z0-9_/~.{}-]/.test(n)) problems.push("characters outside A–Z, 0–9, _ and /");
      const k = n.toLowerCase();
      if (seen.has(k) && seen.get(k) !== n) problems.push(`differs from "${seen.get(k)}" only in case`);
      seen.set(k, n);
      if (problems.length) rows.push({ status: problems.some((p) => /whitespace|double|case/.test(p)) ? "warn" : "info", topic: n, cells: [n, problems.join("; ")] });
    }
    out.push({
      id: "file.names",
      category: "file",
      title: "Topic names are clean",
      status: statusOf(rows),
      summary: rows.some((r) => r.status === "warn") ? `${plural(rows.filter((r) => r.status === "warn").length, "topic name")} will trip up tooling.` : rows.length ? `${plural(rows.length, "topic")} do not follow ROS naming, which is fine outside ROS.` : `All ${a.topics.length} topic names are well-formed.`,
      columns: ["Topic", "Finding"],
      rows,
    });
  }
  // Length and content of the recording.
  {
    const rows: Row[] = [];
    const kinds: [string, number][] = [
      ["cameras", a.topics.filter((t) => t.kind === "image" || t.kind === "video").length],
      ["point clouds", a.topics.filter((t) => t.kind === "cloud").length],
      ["IMUs", a.topics.filter((t) => t.kind === "imu").length],
      ["GNSS", a.topics.filter((t) => t.kind === "gps").length],
      ["poses / odometry", a.topics.filter((t) => t.pose).length],
      ["camera infos", a.topics.filter((t) => t.kind === "caminfo").length],
      ["other", a.topics.filter((t) => t.kind === "other" && !t.pose).length],
    ];
    for (const [k, n] of kinds) rows.push({ status: "info", cells: [k, n] });
    const single = a.topics.filter((t) => t.count === 1 && isSensor(t));
    const short = a.duration < 5;
    out.push({
      id: "file.extent",
      category: "file",
      title: "The recording is long enough to judge",
      status: short || single.length ? "warn" : "pass",
      summary: short ? `Only ${fmt.n(a.duration, 2)} s of data: rate, drift and dropout checks need more than a few seconds to mean anything.` : single.length ? `${plural(single.length, "sensor topic")} with a single message (${single.slice(0, 3).map((t) => t.topic).join(", ")}): nothing can be said about their timing.` : `${fmt.n(a.duration, 1)} s across ${a.topics.length} topics.`,
      columns: ["Kind of topic", "Count"],
      rows,
    });
  }
  // Image without camera info and the other way round is covered; here: orphans.
  {
    const rows: Row[] = [];
    const images = a.topics.filter((t) => t.kind === "image" || t.kind === "video");
    const used = new Set(images.map((i) => matchCamInfo(a, i)?.topic));
    for (const ci of a.topics) if (ci.kind === "caminfo" && !used.has(ci.topic)) rows.push({ status: "info", topic: ci.topic, cells: [ci.topic, ci.count, "calibration is logged but the images are not"] });
    out.push({
      id: "file.orphans",
      category: "file",
      title: "No calibration without its camera",
      status: rows.length ? "info" : "pass",
      summary: rows.length ? `${plural(rows.length, "camera info topic")} without an image topic: the images were left out of this recording.` : "Every camera info topic has its image topic.",
      columns: ["Camera info", "Messages", "Finding"],
      rows,
    });
  }
}

export function evenMoreChecks(a: Analysis, out: Check[], guard: (name: string, fn: () => void) => void): void {
  guard("rate++", () => rate(a, out));
  guard("time++", () => time(a, out));
  guard("calib++", () => calib(a, out));
  guard("coords++", () => coords(a, out));
  guard("camera++", () => cameras(a, out));
  guard("lidar++", () => lidar(a, out));
  guard("nav++", () => nav(a, out));
  guard("robot++", () => robot(a, out));
  guard("artifacts++", () => artifacts(a, out));
  guard("file++", () => file(a, out));
}
