/** Checks that go beyond the first pass: more ways the same talk topics go wrong, plus IMU/GNSS/odometry and robot self-reports. */
import { Vector3 } from "three";
import type { Analysis, TopicInfo } from "./scan";
import { fmt, median, quantile, rateStats, sortedCopy, timeBase } from "./stats";
import { pickBaseFrame } from "./tf";
import { matchCamInfo, trackOf, worst, type Check, type Row, type Status } from "./checks";

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const isSensor = (t: TopicInfo) => t.kind === "image" || t.kind === "video" || t.kind === "cloud" || t.kind === "imu" || t.kind === "gps";
const aligned = (t: TopicInfo) => t.count > 1 && timeBase(t).base === "header stamp";
const statusOf = (rows: Row[], fallback: Status = "pass") => worst(rows.map((r) => r.status), fallback);

/** Depth cameras also publish point clouds; lidar expectations do not apply to them. */
const shortRange = (t: TopicInfo) => !!t.cloud?.samples.length && median(Float64Array.from(t.cloud.samples, (x) => x.rangeMax)) < 15 && !t.schema.endsWith("LaserScan");

function rate(a: Analysis, out: Check[]): void {
  // Bursts: evenly stamped at the sensor, but delivered to the recorder in clumps.
  {
    const rows: Row[] = [];
    let considered = 0;
    for (const t of a.topics) {
      if (!aligned(t) || t.count < 20) continue;
      const r = rateStats(t);
      if (!r.periodic) continue;
      considered++;
      let clumped = 0;
      let run = 1;
      let longest = 1;
      let at = NaN;
      for (let i = 1; i < t.count; i++) {
        if (t.log[i]! - t.log[i - 1]! < 0.2 * r.medianPeriod) {
          clumped++;
          run++;
          if (run > longest) {
            longest = run;
            at = t.log[i]!;
          }
        } else run = 1;
      }
      const share = clumped / t.count;
      if (share > 0.02) rows.push({ status: share > 0.1 ? "warn" : "info", topic: t.topic, t: at, cells: [t.topic, fmt.pct(share), longest, fmt.t(at)] });
    }
    out.push({
      id: "rate.bursts",
      category: "rate",
      title: "Messages arrive evenly, not in bursts",
      status: considered === 0 ? "info" : statusOf(rows),
      summary: considered === 0 ? "Needs periodic topics with header stamps." : rows.some((r) => r.status === "warn") ? `${plural(rows.filter((r) => r.status === "warn").length, "topic")} reach the recorder in clumps although the sensor stamps are evenly spaced: a buffer or a slow link in between.` : `All ${considered} stamped periodic topics are recorded as evenly as they were produced.`,
      columns: ["Topic", "Messages arriving right behind the previous one", "Longest burst (messages)", "At"],
      rows,
      notes: ["A message counts as part of a burst when it is recorded less than 20% of a period after the previous one."],
      tab: "timing",
    });
  }
  // Camera info count vs image count.
  {
    const rows: Row[] = [];
    for (const img of a.topics) {
      if (img.kind !== "image" || img.count < 2) continue;
      const ci = matchCamInfo(a, img);
      if (!ci) continue;
      if (ci.count === 1) rows.push({ status: "pass", topic: img.topic, cells: [img.topic, img.count, ci.topic, ci.count, "published once (latched)"] });
      else {
        const diff = Math.abs(ci.count - img.count);
        const bad = diff > Math.max(2, img.count * 0.02);
        rows.push({ status: bad ? "warn" : "pass", topic: img.topic, cells: [img.topic, img.count, ci.topic, ci.count, bad ? `${diff} ${ci.count < img.count ? "images without camera info" : "camera infos without image"}` : "one per image"] });
      }
    }
    out.push({
      id: "rate.caminfo",
      category: "rate",
      title: "Every image comes with its camera info",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No camera with a camera info topic." : rows.some((r) => r.status === "warn") ? "Image and camera info counts differ: one of the two is being dropped." : "Image and camera info counts match.",
      columns: ["Image topic", "Images", "Camera info topic", "Infos", "Verdict"],
      rows,
    });
  }
  // Message size outliers on every single message, not only the sampled ones.
  {
    const rows: Row[] = [];
    let considered = 0;
    for (const t of a.topics) {
      if ((t.kind !== "image" && t.kind !== "cloud") || t.count < 20) continue;
      considered++;
      const med = median(t.sizes);
      const limit = (t.kind === "cloud" ? 0.3 : 0.4) * med;
      let n = 0;
      let first = NaN;
      let smallest = Infinity;
      for (let i = 0; i < t.count; i++) {
        const s = t.sizes[i]!;
        if (s < limit) {
          if (n === 0) first = t.log[i]!;
          n++;
          if (s < smallest) smallest = s;
        }
      }
      if (n > 0) rows.push({ status: "warn", topic: t.topic, t: first, cells: [t.topic, fmt.bytes(Math.round(med)), n, fmt.bytes(smallest), fmt.t(first)] });
    }
    out.push({
      id: "rate.sizes",
      category: "rate",
      title: "No truncated or nearly empty messages",
      status: considered === 0 ? "info" : statusOf(rows),
      summary: considered === 0 ? "No image or point cloud topics." : rows.length ? `${plural(rows.length, "topic")} contain messages far smaller than usual: black or corrupt frames, or scans with most points missing.` : `Every message on ${plural(considered, "image and point cloud topic")} has a normal size.`,
      columns: ["Topic", "Typical size", "Unusually small messages", "Smallest", "First at"],
      rows,
      notes: ["Looks at the size of every message: under 40% of the median for images, under 30% for point clouds."],
      tab: "timing",
    });
  }
  // Bandwidth.
  {
    const total = a.topics.reduce((s, t) => s + t.bytes, 0) || 1;
    const rows: Row[] = [...a.topics]
      .filter((t) => t.count > 0)
      .sort((x, y) => y.bytes - x.bytes)
      .slice(0, 25)
      .map((t) => ({ status: "info" as Status, topic: t.topic, cells: [t.topic, fmt.bytes(t.bytes), fmt.pct(t.bytes / total), `${fmt.bytes(Math.round(t.bytes / Math.max(a.duration, 1e-3)))}/s`, fmt.bytes(Math.round(t.bytes / t.count))] }));
    out.push({
      id: "rate.bandwidth",
      category: "rate",
      title: "Data rate per topic",
      status: "info",
      summary: `${fmt.bytes(Math.round(total / Math.max(a.duration, 1e-3)))}/s of message payload in total; ${rows[0] ? `${rows[0].cells[0]} is the largest with ${rows[0].cells[2]}` : "no messages"}.`,
      columns: ["Topic", "Payload", "Share", "Rate", "Mean message"],
      rows,
      notes: ["Uncompressed payload sizes. Know your bandwidth before you add sensors and your buffers overflow."],
    });
  }
  // QoS.
  {
    const withQos = a.topics.filter((t) => t.qos?.reliability);
    if (withQos.length) {
      const rows: Row[] = [];
      for (const t of withQos) {
        const r = rateStats(t);
        const lossy = t.qos!.reliability === "best_effort";
        if (lossy && r.dropped > 0) rows.push({ status: "warn", topic: t.topic, cells: [t.topic, "best effort", t.qos!.depth ?? "–", r.dropped, "drops may be the transport giving up, not the sensor"] });
        else if (lossy) rows.push({ status: "info", topic: t.topic, cells: [t.topic, "best effort", t.qos!.depth ?? "–", 0, "no drops seen"] });
      }
      const reliable = withQos.length - withQos.filter((t) => t.qos!.reliability === "best_effort").length;
      out.push({
        id: "rate.qos",
        category: "rate",
        title: "Transport reliability (ROS 2 QoS) explains the drops",
        status: statusOf(rows, "pass"),
        summary: `${reliable} of ${withQos.length} topics were offered as reliable, ${withQos.length - reliable} as best effort${rows.some((r) => r.status === "warn") ? "; some best-effort topics lost messages" : ""}.`,
        columns: ["Topic", "Reliability", "Queue depth", "Est. dropped", "Note"],
        rows,
      });
    }
  }
}

function time(a: Analysis, out: Check[]): void {
  const futureRows: Row[] = [];
  const stepRows: Row[] = [];
  const latRows: Row[] = [];
  let considered = 0;
  for (const t of a.topics) {
    if (!aligned(t) || t.count < 10) continue;
    considered++;
    const d = new Float64Array(t.count);
    let future = 0;
    for (let i = 0; i < t.count; i++) {
      d[i] = t.log[i]! - t.stamp[i]!;
      if (d[i]! < -0.001) future++;
    }
    const sorted = sortedCopy(d.filter(Number.isFinite));
    const p50 = quantile(sorted, 0.5);
    const p95 = quantile(sorted, 0.95);
    const max = sorted[sorted.length - 1]!;
    if (future / t.count > 0.01) futureRows.push({ status: p50 < -0.005 ? "warn" : "info", topic: t.topic, cells: [t.topic, fmt.pct(future / t.count), fmt.ms(-sorted[0]!), fmt.ms(-p50)] });
    const r = rateStats(t);
    const spread = p95 - p50;
    const bad = isSensor(t) && spread > Math.max(0.2, 3 * (r.periodic ? r.medianPeriod : 0));
    latRows.push({ status: bad ? "warn" : "pass", topic: t.topic, cells: [t.topic, fmt.ms(p50), fmt.ms(p95), fmt.ms(max), bad ? "latency varies a lot: stamps taken on receive, or a congested link" : ""] });
    // Steps: compare medians of consecutive blocks of the offset.
    if (t.count >= 40) {
      const w = Math.max(5, Math.min(50, Math.floor(t.count / 20)));
      const meds: number[] = [];
      for (let i = 0; i + w <= t.count; i += w) meds.push(median(d.subarray(i, i + w)));
      const diffs = meds.slice(1).map((m, k) => Math.abs(m - meds[k]!));
      const typical = median(Float64Array.from(diffs));
      for (let k = 0; k < diffs.length; k++) {
        if (diffs[k]! > Math.max(0.05, 8 * typical)) {
          const at = t.log[(k + 1) * w]!;
          stepRows.push({ status: "warn", topic: t.topic, t: at, cells: [t.topic, fmt.t(at), fmt.ms(meds[k + 1]! - meds[k]!)] });
          if (stepRows.length > 40) break;
        }
      }
    }
  }
  const none = "Needs topics whose header stamps are on the recording clock.";
  out.push({
    id: "time.future",
    category: "time",
    title: "Nothing is stamped in the future",
    status: considered === 0 ? "info" : statusOf(futureRows),
    summary: considered === 0 ? none : futureRows.some((r) => r.status === "warn") ? `Stamps on ${plural(futureRows.filter((r) => r.status === "warn").length, "topic")} are later than the time they were recorded: the sensor clock runs ahead of the recorder.` : "No topic is stamped ahead of the recording clock.",
    columns: ["Topic", "Messages stamped ahead", "Largest lead", "Typical lead"],
    rows: futureRows,
    tab: "timing",
  });
  out.push({
    id: "time.steps",
    category: "time",
    title: "No clock steps during the recording",
    status: considered === 0 ? "info" : statusOf(stepRows),
    summary: considered === 0 ? none : stepRows.length ? `${plural(stepRows.length, "sudden change")} in the offset between header stamp and record time: a clock was stepped (NTP/PTP/GPS correction) mid-run.` : "The offset between header stamp and record time never changes abruptly.",
    columns: ["Topic", "At", "Offset changed by"],
    rows: stepRows,
    notes: ["A step is a change of more than 50 ms, and over eight times the usual variation, between consecutive blocks of messages."],
    tab: "timing",
  });
  out.push({
    id: "time.latency",
    category: "time",
    title: "Recording latency is stable",
    status: considered === 0 ? "info" : statusOf(latRows),
    summary: considered === 0 ? none : latRows.some((r) => r.status === "warn") ? `${plural(latRows.filter((r) => r.status === "warn").length, "sensor")} show strongly varying delay between stamp and recording.` : "The delay between header stamp and recording is steady on every topic.",
    columns: ["Topic", "Median", "95th percentile", "Worst", "Note"],
    rows: latRows,
    tab: "timing",
  });
  // Per-point time in point clouds.
  {
    const rows: Row[] = [];
    for (const t of a.topics) {
      if (t.kind !== "cloud" || !t.cloud) continue;
      if (t.schema.endsWith("LaserScan")) {
        rows.push({ status: "info", topic: t.topic, cells: [t.topic, "LaserScan", "2D scan: beam time follows from the scan rate"] });
        continue;
      }
      const f = t.cloud.fields;
      if (f.length === 0 || /event/i.test(t.topic)) continue;
      const tf = f.find((n) => /^(t|time|timestamp|time_stamp|offset_time|point_time|dt|timeoffset|time_offset)$/i.test(n));
      rows.push({ status: tf ? "pass" : shortRange(t) ? "info" : "warn", topic: t.topic, cells: [t.topic, f.join(", ") + (t.cloud.organised ? ` (${t.cloud.organised})` : ""), tf ? `"${tf}"` : shortRange(t) ? "none (depth camera: one exposure, not needed)" : "none: scans cannot be de-skewed for robot motion"] });
    }
    out.push({
      id: "time.pointtime",
      category: "time",
      title: "LiDAR points carry their own timestamp",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No point cloud topics." : rows.some((r) => r.status === "warn") ? "Some point clouds have one stamp for the whole sweep: what does it represent, start or end of the scan?" : "Every point cloud has a per-point time field.",
      columns: ["Topic", "Fields", "Per-point time"],
      rows,
    });
  }
}

function calib(a: Analysis, out: Check[]): void {
  // Field of view.
  {
    const rows: Row[] = [];
    for (const img of a.topics) {
      if (img.kind !== "image") continue;
      const c = matchCamInfo(a, img)?.caminfo?.first;
      const fx = c?.K[0] ?? 0;
      const fy = c?.K[4] ?? 0;
      if (!c || !(fx > 0) || !(fy > 0) || !(c.width > 0)) continue;
      const fisheye = /fisheye|equidistant|kannala/i.test(c.model);
      const deg = (size: number, f: number) => ((fisheye ? size / f : 2 * Math.atan(size / (2 * f))) * 180) / Math.PI;
      const h = deg(c.width, fx);
      const v = deg(c.height, fy);
      const noD = c.D.length === 0 || c.D.every((d) => d === 0);
      const wide = h > 110 && noD && !/rect/.test(img.topic);
      rows.push({ status: wide ? "warn" : "info", topic: img.topic, cells: [img.topic, `${c.width}×${c.height}`, `${h.toFixed(0)}° × ${v.toFixed(0)}°`, c.model || "–", wide ? "very wide lens but no distortion coefficients" : `${((h * 60) / c.width).toFixed(1)} arcmin per pixel`] });
    }
    out.push({
      id: "calib.fov",
      category: "calib",
      title: "Field of view matches the lens you mounted",
      status: rows.length ? statusOf(rows, "info") : "info",
      summary: rows.length === 0 ? "No calibrated cameras." : `Field of view computed from the intrinsics of ${plural(rows.length, "camera")}: compare with the lens datasheet.`,
      columns: ["Camera", "Resolution", "Horizontal × vertical", "Model", "Note"],
      rows,
      tab: "cameras",
    });
  }
  // Raw data.
  {
    const rows: Row[] = [];
    const images = a.topics.filter((t) => t.kind === "image" && t.image);
    for (const img of images) {
      const enc = img.image!.encoding.toLowerCase();
      const lossy = img.image!.compressed && /jpe?g|webp|avif|h26|rvl/.test(enc) && !/png/.test(enc);
      const rect = /rect|undistort/.test(img.topic);
      const base = img.topic.replace(/\/compressed$/, "").replace(/_rect(_color)?|_undistorted/, "_raw");
      const hasRaw = images.some((o) => o !== img && !/rect|undistort/.test(o.topic) && (o.topic.startsWith(base) || o.topic.split("/").slice(0, -1).join("/") === img.topic.split("/").slice(0, -1).join("/")));
      const size = [...img.image!.sizes][0] ?? "?";
      let status: Status = "pass";
      let note = img.image!.compressed ? "lossless compression" : "raw pixels";
      if (rect && !hasRaw) {
        status = "warn";
        note = "only the rectified image is logged: it cannot be re-calibrated later";
      } else if (lossy) {
        status = "info";
        note = "lossy compression: fine for viewing, limits re-processing";
      }
      rows.push({ status, topic: img.topic, cells: [img.topic, size, img.image!.encoding || "?", fmt.bytes(Math.round(img.bytes / Math.max(1, img.count))), note] });
    }
    for (const v of a.topics.filter((t) => t.kind === "video")) rows.push({ status: "info", topic: v.topic, cells: [v.topic, "?", "video", fmt.bytes(Math.round(v.bytes / Math.max(1, v.count))), "lossy video: fine for viewing, limits re-processing"] });
    out.push({
      id: "calib.raw",
      category: "calib",
      title: "Raw data is logged",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No camera topics." : rows.some((r) => r.status === "warn") ? "Some cameras are only stored after rectification." : `${rows.filter((r) => r.status === "pass").length} of ${plural(rows.length, "camera stream")} are stored raw or lossless, ${rows.filter((r) => r.status === "info").length} lossy.`,
      columns: ["Camera", "Resolution", "Encoding", "Bytes per frame", "Verdict"],
      rows,
    });
  }
  // Sensor positions.
  {
    const base = pickBaseFrame(a.tf);
    const frames = [...new Set(a.topics.filter((t) => (isSensor(t) || t.kind === "caminfo") && t.frameId).map((t) => t.frameId!))].filter((f) => a.tf.has(f));
    const rows: Row[] = [];
    if (base && frames.length) {
      const pos = new Map<string, Vector3>();
      for (const f of frames) {
        const m = a.tf.lookup(base, f, a.duration / 2);
        if (m) pos.set(f, new Vector3().setFromMatrixPosition(m));
      }
      for (const [f, p] of pos) {
        const twins = [...pos].filter(([g, q]) => g !== f && q.distanceTo(p) < 1e-3).map(([g]) => g);
        const far = p.length() > 30;
        rows.push({
          status: far || (twins.length && p.length() > 0) ? "warn" : "pass",
          cells: [f, `${p.x.toFixed(3)}, ${p.y.toFixed(3)}, ${p.z.toFixed(3)}`, fmt.m(p.length()), far ? "implausibly far from the robot" : twins.length ? `exactly the same position as ${twins.join(", ")}: copied or placeholder extrinsics?` : ""],
        });
      }
    }
    out.push({
      id: "calib.positions",
      category: "calib",
      title: "Sensor positions are plausible",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "Needs sensor frames connected to a base frame." : rows.some((r) => r.status === "warn") ? `${plural(rows.filter((r) => r.status === "warn").length, "sensor frame")} sit at a suspicious position relative to "${base}".` : `${plural(rows.length, "sensor frame")} at distinct, nearby positions relative to "${base}".`,
      columns: ["Frame", `Position in ${base ?? "base"} (x, y, z in m)`, "Distance", "Note"],
      rows,
      tab: "frames",
    });
  }
  // Dynamic transforms.
  {
    const rows: Row[] = [];
    for (const [child, e] of a.tf.edges) {
      if (e.isStatic || e.t.length < 3) continue;
      if (a.tf.isConstant(child)) {
        rows.push({ status: "info", cells: [`${e.parent} → ${child}`, e.t.length, "–", "–", "never changes: could be published once on /tf_static"] });
        continue;
      }
      const dts = new Float64Array(e.t.length - 1);
      let maxGap = 0;
      let at = 0;
      for (let i = 1; i < e.t.length; i++) {
        dts[i - 1] = e.t[i]! - e.t[i - 1]!;
        if (dts[i - 1]! > maxGap) {
          maxGap = dts[i - 1]!;
          at = e.t[i - 1]!;
        }
      }
      const med = median(dts);
      const late = e.t[0]! > Math.max(2, 0.05 * a.duration);
      const early = e.t[e.t.length - 1]! < a.duration - Math.max(2, 0.05 * a.duration);
      const gap = maxGap > Math.max(0.5, 5 * med);
      rows.push({
        status: gap || late || early ? "warn" : "pass",
        t: gap ? at : undefined,
        cells: [`${e.parent} → ${child}`, e.t.length, fmt.hz(1 / med), fmt.ms(maxGap), [gap && `stops updating for ${fmt.ms(maxGap)} at ${fmt.t(at)}`, late && `first seen at ${fmt.t(e.t[0]!)}`, early && `last seen at ${fmt.t(e.t[e.t.length - 1]!)}`].filter(Boolean).join("; ")],
      });
    }
    rows.sort((x, y) => ["warn", "pass", "info"].indexOf(x.status!) - ["warn", "pass", "info"].indexOf(y.status!));
    out.push({
      id: "calib.tfdynamic",
      category: "calib",
      title: "Moving transforms keep updating",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No dynamic transforms." : rows.some((r) => r.status === "warn") ? `${plural(rows.filter((r) => r.status === "warn").length, "transform")} stall or do not cover the whole recording: everything looked up through them is stale.` : `${plural(rows.filter((r) => r.status === "pass").length, "moving transform")} updated continuously.`,
      columns: ["Transform", "Updates", "Rate", "Largest gap", "Note"],
      rows: rows.slice(0, 60),
      tab: "frames",
    });
  }
}

function cameras(a: Analysis, out: Check[]): void {
  const cams = a.topics.filter((t) => t.kind === "image" && t.image && t.image.samples.length >= 3);
  const contrastRows: Row[] = [];
  const colorRows: Row[] = [];
  const level: { t: TopicInfo; mean: number }[] = [];
  for (const cam of cams) {
    const s = cam.image!.samples;
    const med = median(Float64Array.from(s, (x) => x.contrast));
    const low = s.filter((x) => x.contrast < Math.max(12, 0.35 * med));
    if (med < 35) contrastRows.push({ status: "warn", topic: cam.topic, cells: [cam.topic, med.toFixed(0), "–", "flat image for the whole recording: fog, dirt, lens cap or wrong exposure"] });
    else if (low.length) contrastRows.push({ status: "warn", topic: cam.topic, t: low[0]!.t, cells: [cam.topic, med.toFixed(0), `${low.length} of ${s.length} sampled frames`, `contrast collapses, first at ${fmt.t(low[0]!.t)}`] });
    else contrastRows.push({ status: "pass", topic: cam.topic, cells: [cam.topic, med.toFixed(0), "0", ""] });

    const lit = s.filter((x) => x.mean > 25 && x.mean < 235);
    const enc = cam.image!.encoding.toLowerCase();
    const mono = /mono|^8uc1|^16uc1|32fc1|depth/.test(enc);
    // Depth, label and other rendered images are not photographs: colour and exposure mean nothing there.
    if (/depth|disparity|projected|label|mask|segment|thermal/i.test(cam.topic)) continue;
    level.push({ t: cam, mean: median(Float64Array.from(s, (x) => x.mean)) });
    if (mono || lit.length < 3) continue;
    const ch = [0, 1, 2].map((k) => median(Float64Array.from(lit, (x) => x.rgb[k]!)));
    const hi = Math.max(...ch);
    const lo = Math.max(1, Math.min(...ch));
    const grey = lit.every((x) => Math.abs(x.rgb[0] - x.rgb[1]) < 0.6 && Math.abs(x.rgb[1] - x.rgb[2]) < 0.6);
    const cast = hi / lo;
    const which = ["red", "green", "blue"][ch.indexOf(hi)]!;
    colorRows.push({
      status: grey ? "info" : cast > 1.7 ? "warn" : "pass",
      topic: cam.topic,
      cells: [cam.topic, ch.map((v) => v.toFixed(0)).join(" / "), grey ? "grey image in a colour encoding" : cast > 1.7 ? `strong ${which} cast (×${cast.toFixed(1)}): white balance, or a wrong Bayer pattern / channel order` : "balanced"],
    });
  }
  out.push({
    id: "camera.contrast",
    category: "camera",
    title: "Images have contrast",
    status: cams.length ? statusOf(contrastRows) : "info",
    summary: cams.length === 0 ? "No image topics." : contrastRows.some((r) => r.status === "warn") ? `${plural(contrastRows.filter((r) => r.status === "warn").length, "camera")} deliver flat, washed-out frames.` : "Every camera uses a healthy part of its brightness range.",
    columns: ["Camera", "Typical contrast (5–95% spread, 0–255)", "Flat frames", "Note"],
    rows: contrastRows,
    tab: "cameras",
  });
  out.push({
    id: "camera.colour",
    category: "camera",
    title: "Colours are balanced",
    status: colorRows.length ? statusOf(colorRows) : "info",
    summary: colorRows.length === 0 ? "No colour cameras." : colorRows.some((r) => r.status === "warn") ? `${plural(colorRows.filter((r) => r.status === "warn").length, "camera")} have a strong colour cast.` : "No camera has a strong colour cast.",
    columns: ["Camera", "Mean R / G / B", "Verdict"],
    rows: colorRows,
    tab: "cameras",
  });
  {
    const rows: Row[] = [];
    if (level.length >= 3) {
      const all = median(Float64Array.from(level, (x) => x.mean));
      for (const l of level) {
        const off = Math.abs(l.mean - all) > 70;
        rows.push({ status: off ? "warn" : "pass", topic: l.t.topic, cells: [l.t.topic, l.mean.toFixed(0), off ? `${l.mean > all ? "much brighter" : "much darker"} than the other cameras (median ${all.toFixed(0)})` : ""] });
      }
    }
    out.push({
      id: "camera.match",
      category: "camera",
      title: "Cameras agree on brightness",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "Needs three or more cameras." : rows.some((r) => r.status === "warn") ? "One camera is exposed very differently from the rest of the rig." : `${level.length} cameras are exposed alike.`,
      columns: ["Camera", "Median brightness (0–255)", "Note"],
      rows,
      tab: "cameras",
    });
  }
}

function lidar(a: Analysis, out: Check[]): void {
  const lidars = a.topics.filter((t) => t.kind === "cloud" && t.cloud && t.cloud.samples.length > 0);
  const nearRows: Row[] = [];
  const intRows: Row[] = [];
  for (const l of lidars) {
    const s = l.cloud!.samples;
    const near = median(Float64Array.from(s, (x) => x.near));
    if (shortRange(l)) nearRows.push({ status: "info", topic: l.topic, cells: [l.topic, fmt.pct(near), "short-range sensor (depth camera): close returns are expected"] });
    else nearRows.push({ status: near > 0.05 ? "warn" : "pass", topic: l.topic, cells: [l.topic, fmt.pct(near), near > 0.05 ? "many returns within 1 m: the robot's own body is in the cloud" : ""] });
    const lo = Math.min(...s.map((x) => x.intMin));
    const hi = Math.max(...s.map((x) => x.intMax));
    if (!Number.isFinite(lo)) intRows.push({ status: "info", topic: l.topic, cells: [l.topic, "–", "no intensity field"] });
    else intRows.push({ status: hi === lo ? "warn" : "pass", topic: l.topic, cells: [l.topic, `${fmt.n(lo, 1)} … ${fmt.n(hi, 1)}`, hi === lo ? "constant: intensity is not filled in" : ""] });
  }
  out.push({
    id: "lidar.near",
    category: "lidar",
    title: "The robot does not see itself",
    status: lidars.length ? statusOf(nearRows) : "info",
    summary: lidars.length === 0 ? "No point cloud topics." : nearRows.some((r) => r.status === "warn") ? `${plural(nearRows.filter((r) => r.status === "warn").length, "lidar")} return many points on the robot itself.` : "Hardly any returns within 1 m of the sensor.",
    columns: ["LiDAR", "Returns within 1 m", "Note"],
    rows: nearRows,
    tab: "lidar",
  });
  out.push({
    id: "lidar.intensity",
    category: "lidar",
    title: "Intensity is recorded",
    status: lidars.length ? statusOf(intRows, "pass") : "info",
    summary: lidars.length === 0 ? "No point cloud topics." : intRows.some((r) => r.status === "warn") ? "An intensity field exists but always holds the same value." : `${intRows.filter((r) => r.status === "pass").length} of ${plural(lidars.length, "lidar")} carry varying intensity.`,
    columns: ["LiDAR", "Intensity range", "Note"],
    rows: intRows,
    tab: "lidar",
  });
}

function nav(a: Analysis, out: Check[]): void {
  const imus = a.topics.filter((t) => t.imu && t.imu.n + t.imu.nonFinite > 0);
  {
    const rows: Row[] = [];
    const covRows: Row[] = [];
    for (const t of imus) {
      const u = t.imu!;
      const problems: string[] = [];
      let status: Status = "pass";
      if (u.nonFinite) {
        status = "fail";
        problems.push(`${u.nonFinite} samples with NaN/inf`);
      }
      const spanA = Math.max(...u.maxA.map((v, i) => v - u.minA[i]!));
      const spanW = Math.max(...u.maxW.map((v, i) => v - u.minW[i]!));
      if (u.n > 20 && spanA === 0) {
        status = worst([status, "fail"]);
        problems.push("acceleration never changes");
      } else if (u.n > 20 && u.stuck / u.n > 0.2) {
        status = worst([status, "warn"]);
        problems.push(`${fmt.pct(u.stuck / u.n)} of samples repeat the previous one exactly (first at ${fmt.t(u.firstStuckAt)}): driver republishing stale data`);
      }
      if (u.n > 20 && spanW === 0) {
        status = worst([status, "warn"]);
        problems.push("angular velocity never changes");
      }
      // Clipping: the extreme value is hit many times on a round number of g.
      const peak = Math.max(...u.maxA.map(Math.abs), ...u.minA.map(Math.abs));
      for (const g of [2, 4, 8, 16]) if (Math.abs(peak - g * 9.80665) < 0.05) problems.push(`peak acceleration is exactly ${g} g: the accelerometer may be clipping`), (status = worst([status, "warn"]));
      const bias = Math.hypot(...u.meanW);
      if (bias > 0.05) problems.push(`mean angular velocity ${fmt.n(bias, 3)} rad/s (${fmt.n((bias * 180) / Math.PI, 1)}°/s): turning on average, or a gyro bias`);
      rows.push({ status, topic: t.topic, t: u.stuck ? u.firstStuckAt : undefined, cells: [t.topic, u.n, `${fmt.n(spanA, 2)} m/s²`, `${fmt.n(spanW, 3)} rad/s`, fmt.n(u.stdNorm, 3), problems.join("; ")] });
      const c = u.cov;
      const unset = [c.accel, c.gyro].filter((x) => x === "unset").length;
      covRows.push({
        status: unset ? "warn" : "pass",
        topic: t.topic,
        cells: [t.topic, u.hasOrientation ? (u.badOrientation ? `${u.badOrientation} not normalised` : "valid") : "not provided", c.orientation, c.gyro, c.accel, unset ? "all-zero covariance claims a perfect sensor: filters will over-trust it" : ""],
      });
      if (u.badOrientation) covRows[covRows.length - 1]!.status = "warn";
    }
    out.push({
      id: "nav.imu",
      category: "nav",
      title: "IMU signal is alive",
      status: imus.length ? statusOf(rows) : "info",
      summary: imus.length === 0 ? "No IMU topic." : rows.some((r) => r.status !== "pass") ? `${plural(rows.filter((r) => r.status !== "pass").length, "IMU")} with stuck, clipped or invalid samples.` : `${plural(imus.length, "IMU")} with varying, finite readings.`,
      columns: ["Topic", "Samples", "Acceleration span", "Angular velocity span", "Std of |a|", "Findings"],
      rows,
      tab: "timing",
    });
    out.push({
      id: "nav.imucov",
      category: "nav",
      title: "IMU orientation and covariances are filled in",
      status: imus.length ? statusOf(covRows) : "info",
      summary: imus.length === 0 ? "No IMU topic." : covRows.some((r) => r.status === "warn") ? "Some IMU messages have placeholder covariances or invalid orientation." : "Covariances are set or explicitly marked unknown.",
      columns: ["Topic", "Orientation", "Orientation cov.", "Gyro cov.", "Accel cov.", "Note"],
      rows: covRows,
    });
  }
  // GNSS fix quality.
  {
    const rows: Row[] = [];
    const gpss = a.topics.filter((t) => t.gps && t.gps.t.length > 0);
    for (const t of gpss) {
      const g = t.gps!;
      const n = g.t.length;
      let noFix = 0;
      let firstNoFix = NaN;
      let zero = 0;
      let nan = 0;
      let known = 0;
      for (let i = 0; i < n; i++) {
        const lat = g.lla[i * 3]!;
        const lon = g.lla[i * 3 + 1]!;
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) nan++;
        else if (lat === 0 && lon === 0) zero++;
        const s = g.status[i]!;
        if (Number.isFinite(s)) {
          known++;
          if (s < 0) {
            if (noFix === 0) firstNoFix = g.t[i]!;
            noFix++;
          }
        }
      }
      const sig = sortedCopy(g.sigma.filter(Number.isFinite));
      const problems: string[] = [];
      let status: Status = "pass";
      if (nan + zero > 0) {
        status = nan + zero > n * 0.05 ? "fail" : "warn";
        problems.push(`${nan + zero} fixes are NaN or at 0°, 0°`);
      }
      if (noFix > 0) {
        status = worst([status, noFix > n * 0.05 ? "fail" : "warn"]);
        problems.push(`no fix for ${fmt.pct(noFix / n)} of messages, first at ${fmt.t(firstNoFix)}`);
      }
      if (sig.length && quantile(sig, 0.5) > 5) {
        status = worst([status, "warn"]);
        problems.push("reported accuracy worse than 5 m");
      }
      if (sig.length === 0) problems.push("no position covariance");
      rows.push({ status, topic: t.topic, t: noFix ? firstNoFix : undefined, cells: [t.topic, n, known ? fmt.pct(1 - noFix / known) : "status not reported", sig.length ? `${fmt.m(quantile(sig, 0.5))} / ${fmt.m(sig[sig.length - 1]!)}` : "–", problems.join("; ")] });
    }
    out.push({
      id: "nav.gps",
      category: "nav",
      title: "GNSS has a fix",
      status: gpss.length ? statusOf(rows) : "info",
      summary: gpss.length === 0 ? "No GNSS topic." : rows.some((r) => r.status !== "pass") ? `${plural(rows.filter((r) => r.status !== "pass").length, "GNSS topic")} lose the fix or report poor accuracy.` : "Fix held for the whole recording.",
      columns: ["Topic", "Fixes", "With fix", "Reported accuracy (median / worst)", "Findings"],
      rows,
      tab: "trajectory",
    });
  }
  // Pose topics: orientation, speed, twist.
  const poses = a.topics.filter((t) => t.pose && t.pose.t.length >= 10);
  {
    const quatRows: Row[] = [];
    const speedRows: Row[] = [];
    const twistRows: Row[] = [];
    for (const t of poses) {
      const p = t.pose!;
      const n = p.t.length;
      let bad = 0;
      let zeroQ = 0;
      let nan = 0;
      for (let i = 0; i < n; i++) {
        const q = Math.hypot(p.q[i * 4]!, p.q[i * 4 + 1]!, p.q[i * 4 + 2]!, p.q[i * 4 + 3]!);
        if (q < 1e-9) zeroQ++;
        else if (Math.abs(q - 1) > 1e-2) bad++;
        if (!Number.isFinite(p.xyz[i * 3]!) || !Number.isFinite(p.xyz[i * 3 + 1]!)) nan++;
      }
      const qs: Status = nan ? "fail" : bad || zeroQ === n ? "warn" : "pass";
      quatRows.push({ status: qs, topic: t.topic, cells: [t.topic, n, nan ? `${nan} NaN positions` : "finite", zeroQ === n ? "all zero: orientation not provided" : bad ? `${bad} not unit length` : zeroQ ? `${zeroQ} zero` : "unit quaternions", p.covariance] });

      // Speed over windows of at least 0.2 s, so that position noise does not dominate.
      const speeds: number[] = [];
      const at: number[] = [];
      let j = 0;
      for (let i = 0; i < n; i++) {
        while (j < n - 1 && p.t[j]! - p.t[i]! < 0.2) j++;
        const dt = p.t[j]! - p.t[i]!;
        if (dt < 0.1) continue;
        const d = Math.hypot(p.xyz[j * 3]! - p.xyz[i * 3]!, p.xyz[j * 3 + 1]! - p.xyz[i * 3 + 1]!, p.xyz[j * 3 + 2]! - p.xyz[i * 3 + 2]!);
        if (Number.isFinite(d)) {
          speeds.push(d / dt);
          at.push(p.t[i]!);
        }
      }
      if (speeds.length > 5) {
        const sorted = sortedCopy(speeds);
        const p99 = quantile(sorted, 0.99);
        let maxAcc = 0;
        let accAt = NaN;
        let k = 0;
        for (let i = 0; i < speeds.length; i++) {
          while (k < speeds.length - 1 && at[k]! - at[i]! < 0.2) k++;
          const dt = at[k]! - at[i]!;
          if (dt < 0.2) break;
          const acc = Math.abs(speeds[k]! - speeds[i]!) / dt;
          if (acc > maxAcc) {
            maxAcc = acc;
            accAt = at[k]!;
          }
        }
        const fast = p99 > 70;
        const jerky = maxAcc > 50 && p99 > 0.2;
        speedRows.push({
          status: fast || jerky ? "warn" : "pass",
          topic: t.topic,
          t: jerky ? accAt : undefined,
          cells: [t.topic, `${fmt.n(quantile(sorted, 0.5), 2)} m/s`, `${fmt.n(p99, 2)} m/s (${fmt.n(p99 * 3.6, 0)} km/h)`, `${fmt.n(maxAcc, 1)} m/s²`, fast ? "faster than 250 km/h: wrong units or scale?" : jerky ? `acceleration over 5 g at ${fmt.t(accAt)}: the pose is jumping` : ""],
        });
      }
      // Twist vs differentiated position.
      let sumTwist = 0;
      let sumDiff = 0;
      let c = 0;
      for (let i = 1; i < n; i++) {
        const v = p.speed[i]!;
        const dt = p.t[i]! - p.t[i - 1]!;
        if (!Number.isFinite(v) || !(dt > 0)) continue;
        sumTwist += v * dt;
        sumDiff += Math.hypot(p.xyz[i * 3]! - p.xyz[i * 3 - 3]!, p.xyz[i * 3 + 1]! - p.xyz[i * 3 - 2]!, p.xyz[i * 3 + 2]! - p.xyz[i * 3 - 1]!);
        c++;
      }
      if (c > 10 && (sumDiff > 1 || sumTwist > 1)) {
        const ratio = sumTwist / Math.max(sumDiff, 1e-9);
        const off = ratio < 0.8 || ratio > 1.25;
        twistRows.push({ status: off ? "warn" : "pass", topic: t.topic, cells: [t.topic, fmt.m(sumDiff), fmt.m(sumTwist), ratio > 100 ? ">100" : ratio.toFixed(2), off ? "velocity and position disagree: different sources, units or scale" : ""] });
      }
    }
    out.push({
      id: "nav.pose",
      category: "nav",
      title: "Poses are finite with valid orientation",
      status: poses.length ? statusOf(quatRows) : "info",
      summary: poses.length === 0 ? "No pose or odometry topic." : quatRows.some((r) => r.status !== "pass") ? `${plural(quatRows.filter((r) => r.status !== "pass").length, "pose topic")} with NaN positions or invalid quaternions.` : `${plural(poses.length, "pose topic")} with finite positions and unit quaternions.`,
      columns: ["Topic", "Poses", "Position", "Orientation", "Covariance"],
      rows: quatRows,
      tab: "trajectory",
    });
    out.push({
      id: "nav.speed",
      category: "nav",
      title: "Speed and acceleration are physically plausible",
      status: speedRows.length ? statusOf(speedRows) : "info",
      summary: speedRows.length === 0 ? "No pose or odometry topic with enough samples." : speedRows.some((r) => r.status === "warn") ? `Impossible motion on ${plural(speedRows.filter((r) => r.status === "warn").length, "pose topic")}.` : "Speeds and accelerations derived from the poses are plausible.",
      columns: ["Topic", "Median speed", "Top speed (99%)", "Peak acceleration", "Note"],
      rows: speedRows,
      tab: "trajectory",
    });
    out.push({
      id: "nav.twist",
      category: "nav",
      title: "Odometry velocity matches its own position",
      status: twistRows.length ? statusOf(twistRows) : "info",
      summary: twistRows.length === 0 ? "No moving odometry topic with a twist." : twistRows.some((r) => r.status === "warn") ? "Integrated velocity and travelled distance disagree on some odometry topics." : "Integrated velocity agrees with the distance travelled.",
      columns: ["Topic", "Distance from positions", "Distance from velocity", "Ratio", "Note"],
      rows: twistRows,
      tab: "trajectory",
    });
  }
  // Agreement between position sources.
  {
    const tracks = a.topics.map(trackOf).filter((x) => x != undefined && x.length > 0 && x.jumps.length === 0);
    const rows: Row[] = [];
    const longest = Math.max(0, ...tracks.map((x) => x!.length));
    if (tracks.length >= 2 && longest > 20) {
      const ref = median(Float64Array.from(tracks, (x) => x!.length));
      for (const tr of tracks) {
        const ratio = tr!.length / ref;
        const off = ratio < 0.85 || ratio > 1.18;
        rows.push({ status: off ? "warn" : "pass", topic: tr!.topic, cells: [tr!.topic, tr!.kind, fmt.m(tr!.length), ratio.toFixed(2), off ? "travelled distance differs from the other sources: scale error, drift or noise" : ""] });
      }
    }
    out.push({
      id: "nav.agree",
      category: "nav",
      title: "Position sources agree on the distance travelled",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "Needs two or more pose/GNSS topics covering more than 20 m." : rows.some((r) => r.status === "warn") ? "Position sources disagree by more than 15% on how far the robot went." : `${plural(rows.length, "source")} agree within 15%.`,
      columns: ["Topic", "Kind", "Distance travelled", "Relative to median", "Note"],
      rows,
      tab: "trajectory",
    });
  }
  // Is the robot standing still when the recording starts and stops?
  {
    const rows: Row[] = [];
    for (const t of poses) {
      const p = t.pose!;
      const n = p.t.length;
      const win = Math.min(2, a.duration / 4);
      const moved = (from: number, to: number) => {
        let d = 0;
        for (let i = 1; i < n; i++) if (p.t[i]! >= from && p.t[i]! <= to) d += Math.hypot(p.xyz[i * 3]! - p.xyz[i * 3 - 3]!, p.xyz[i * 3 + 1]! - p.xyz[i * 3 - 2]!);
        return d / Math.max(win, 1e-3);
      };
      const v0 = moved(p.t[0]!, p.t[0]! + win);
      const v1 = moved(p.t[n - 1]! - win, p.t[n - 1]!);
      const word = (v: number) => (v < 0.05 ? "standing still" : `moving at ${fmt.n(v, 2)} m/s`);
      rows.push({ status: v0 > 0.5 || v1 > 0.5 ? "warn" : "pass", topic: t.topic, cells: [t.topic, word(v0), word(v1), v0 > 0.5 || v1 > 0.5 ? "recording cut in mid-motion: the start or end of the run is missing" : ""] });
    }
    out.push({
      id: "run.stationary",
      category: "run",
      title: "The recording starts and ends with the robot at rest",
      status: rows.length ? statusOf(rows) : "info",
      summary: rows.length === 0 ? "No pose or odometry topic." : rows.some((r) => r.status === "warn") ? "The robot is already (or still) moving at the edge of the recording." : "The robot is at rest, or slow, at both ends.",
      columns: ["Topic", "First seconds", "Last seconds", "Note"],
      rows,
      tab: "trajectory",
    });
  }
}

function robot(a: Analysis, out: Check[]): void {
  {
    const rows: Row[] = [];
    const topics = a.topics.filter((t) => t.joints);
    for (const t of topics) {
      const j = t.joints!;
      if (j.nonFinite) rows.push({ status: "fail", topic: t.topic, cells: [t.topic, "–", "–", "–", `${j.nonFinite} NaN/inf positions`] });
      if (j.nameChanges) rows.push({ status: "warn", topic: t.topic, cells: [t.topic, "–", "–", "–", `joint list changes ${j.nameChanges} times: several publishers on one topic?`] });
      const r = rateStats(t);
      for (let i = 0; i < j.min.length; i++) {
        const span = j.max[i]! - j.min[i]!;
        if (!Number.isFinite(span)) continue;
        // A step that would need more than ~20 rad/s (or m/s) is not a real joint motion.
        const limit = Math.max(0.3, 20 * (Number.isFinite(r.medianPeriod) ? r.medianPeriod : 0.01));
        const jump = j.maxStep[i]! > limit;
        rows.push({
          status: jump ? "warn" : span < 1e-6 ? "info" : "pass",
          topic: t.topic,
          t: jump ? j.maxStepAt[i]! : undefined,
          cells: [t.topic, j.names[i] ?? `#${i}`, `${fmt.n(j.min[i]!, 3)} … ${fmt.n(j.max[i]!, 3)}`, fmt.n(j.maxStep[i]!, 4), jump ? `jumps at ${fmt.t(j.maxStepAt[i]!)}: encoder glitch, wrap-around or dropped data` : span < 1e-6 ? "never moves" : ""],
        });
      }
    }
    rows.sort((x, y) => ["fail", "warn", "pass", "info"].indexOf(x.status!) - ["fail", "warn", "pass", "info"].indexOf(y.status!));
    out.push({
      id: "robot.joints",
      category: "robot",
      title: "Joint positions are continuous",
      status: topics.length ? statusOf(rows) : "info",
      summary: topics.length === 0 ? "No sensor_msgs/JointState topic." : rows.some((r) => r.status === "warn" || r.status === "fail") ? `${plural(rows.filter((r) => r.status === "warn" || r.status === "fail").length, "joint")} jump or hold invalid values.` : `${rows.filter((r) => r.status === "pass").length} joints move smoothly, ${rows.filter((r) => r.status === "info").length} never move.`,
      columns: ["Topic", "Joint", "Range", "Largest step", "Note"],
      rows: rows.slice(0, 80),
    });
  }
  const report = (id: string, title: string, key: "diagnostics" | "logs", names: string[], badFrom: number, none: string) => {
    const topics = a.topics.filter((t) => t[key]);
    const rows: Row[] = [];
    const levels: number[] = [];
    for (const t of topics) {
      const l = t[key]!;
      l.levels.forEach((c, i) => (levels[i] = (levels[i] ?? 0) + c));
      const top = [...l.top].sort((x, y) => y[1].level - x[1].level || y[1].count - x[1].count).slice(0, 15);
      for (const [text, e] of top) rows.push({ status: e.level >= badFrom ? "warn" : "info", topic: t.topic, t: e.firstAt, cells: [names[e.level] ?? String(e.level), e.count, fmt.t(e.firstAt), text] });
    }
    const bad = levels.slice(badFrom).reduce((s, c) => s + (c ?? 0), 0);
    out.push({
      id,
      category: "robot",
      title,
      status: topics.length === 0 ? "info" : bad ? "warn" : "pass",
      summary: topics.length === 0 ? none : `${names.map((n, i) => `${(levels[i] ?? 0).toLocaleString()} ${n}`).join(", ")}.${bad ? " The robot told you something was wrong." : ""}`,
      columns: ["Level", "Count", "First at", "Message (numbers replaced by #)"],
      rows,
      tab: "timing",
    });
  };
  report("robot.diagnostics", "The robot's own diagnostics are clean", "diagnostics", ["OK", "WARN", "ERROR", "STALE"], 2, "No diagnostic_msgs/DiagnosticArray topic.");
  report("robot.logs", "No errors in the log output", "logs", ["DEBUG", "INFO", "WARN", "ERROR", "FATAL"], 3, "No /rosout or log topic.");
}

function file(a: Analysis, out: Check[]): void {
  const groups = new Map<string, TopicInfo[]>();
  for (const t of a.topics) {
    if (t.count < 20 || t.bytes / t.count < 1000) continue;
    const key = `${t.schema}|${t.count}|${t.bytes}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const rows: Row[] = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    // Same count and bytes: confirm with the per-message sizes before calling it a duplicate.
    const same = g.slice(1).filter((t) => t.sizes.every((s, i) => s === g[0]!.sizes[i]) && t.log.every((v, i) => Math.abs(v - g[0]!.log[i]!) < 0.05));
    const variable = g[0]!.sizes.some((s) => s !== g[0]!.sizes[0]);
    if (same.length && variable) rows.push({ status: "info", cells: [[g[0]!, ...same].map((t) => t.topic).join(", "), g[0]!.schemaName, g[0]!.count, fmt.bytes(g[0]!.bytes * same.length)] });
  }
  out.push({
    id: "file.duplicates",
    category: "file",
    title: "No topic is recorded twice",
    status: rows.length ? "warn" : "pass",
    summary: rows.length ? `${plural(rows.length, "group")} of topics look identical message for message: the same data recorded under several names.` : "No two topics carry identical data.",
    columns: ["Topics", "Schema", "Messages each", "Wasted"],
    rows: rows.map((r) => ({ ...r, status: "warn" as Status })),
  });
}

export function moreChecks(a: Analysis, out: Check[], guard: (name: string, fn: () => void) => void): void {
  guard("rate+", () => rate(a, out));
  guard("time+", () => time(a, out));
  guard("calib+", () => calib(a, out));
  guard("camera+", () => cameras(a, out));
  guard("lidar+", () => lidar(a, out));
  guard("nav", () => nav(a, out));
  guard("robot", () => robot(a, out));
  guard("file+", () => file(a, out));
}
