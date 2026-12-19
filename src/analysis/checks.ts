import { Matrix4, Quaternion, Vector3 } from "three";
import type { Analysis, TopicInfo } from "./scan";
import { SECTORS } from "./scan";
import { GRID_H, GRID_W } from "./image";
import { fmt, llaToLocal, median, quantile, rateStats, sortedCopy } from "./stats";
import { pickBaseFrame } from "./tf";
import { moreChecks } from "./checks2";
import { evenMoreChecks } from "./checks3";

export type Status = "fail" | "warn" | "pass" | "info";

export interface Row {
  status?: Status;
  cells: (string | number)[];
  /** Jump the time cursor here when the row is clicked. */
  t?: number;
  topic?: string;
}

export interface Check {
  id: string;
  category: string;
  title: string;
  status: Status;
  summary: string;
  columns?: string[];
  rows?: Row[];
  notes?: string[];
  /** Tab where the same thing can be verified by eye. */
  tab?: string;
}

export const CATEGORIES: { id: string; title: string; talk?: string; note?: string }[] = [
  { id: "rate", title: "Time between samples", talk: "Monitor time between samples: do you drop images somewhere?" },
  { id: "time", title: "Timestamps", talk: "Is your reference time common between sensors? Decide and understand what your timestamp represents." },
  { id: "calib", title: "Calibration & transforms", talk: "Log raw and store calibration with the dataset. Good transforms make cross-visualisation trivial." },
  { id: "coords", title: "Coordinate systems", talk: "Understand which one you are using. Is that sensor the sensor you think (left/right, right side up)?" },
  { id: "camera", title: "Cameras", talk: "Automate cheap checks: blur, exposure, frozen frames, occlusion." },
  { id: "lidar", title: "LiDAR", talk: "Dirty or blocked lidar is not detected unless you look. Know your point density and range." },
  { id: "nav", title: "IMU, GNSS & odometry", note: "Not from the talk: the signals localisation is built on have to be alive, finite and consistent with each other." },
  { id: "run", title: "Start & end of run", talk: "Monitor start and end of runs: do you start where the previous run ended, or teleport?" },
  { id: "robot", title: "Robot state & self-reports", note: "Not from the talk: joints that jump, and the errors the robot already reported about itself." },
  { id: "artifacts", title: "Versioned artifacts", talk: "Version artifacts: configs + calibrations + datasets + code revisions." },
  { id: "file", title: "File health", talk: "Usable out of the box? Can every message be decoded?" },
];

const ORDER: Status[] = ["fail", "warn", "pass", "info"];
export function worst(list: (Status | undefined)[], fallback: Status = "pass"): Status {
  let best: Status | undefined;
  for (const s of list) {
    if (s == undefined || s === "info") continue;
    if (best == undefined || ORDER.indexOf(s) < ORDER.indexOf(best)) best = s;
  }
  return best ?? fallback;
}

const isSensor = (t: TopicInfo) => t.kind === "image" || t.kind === "video" || t.kind === "cloud" || t.kind === "imu" || t.kind === "gps";
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

function dirname(topic: string): string {
  const i = topic.lastIndexOf("/");
  return i <= 0 ? "" : topic.slice(0, i);
}

/** Find the CameraInfo topic that belongs to an image topic. */
export function matchCamInfo(a: Analysis, image: TopicInfo): TopicInfo | undefined {
  const infos = a.topics.filter((t) => t.kind === "caminfo" && t.caminfo);
  if (infos.length === 0) return undefined;
  const d1 = dirname(image.topic);
  const d2 = dirname(d1);
  let best: TopicInfo | undefined;
  let bestScore = 0;
  for (const c of infos) {
    const cd = dirname(c.topic);
    let score = 0;
    if (cd === d1 && d1 !== "") score = 4;
    else if (cd === d2 && d2 !== "") score = 3;
    else if (d1 !== "" && dirname(cd) === d1) score = 2;
    if (image.frameId && c.frameId === image.frameId) score += 5;
    if (score > bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}

function describeDirection(v: Vector3): string {
  const ax = Math.abs(v.x);
  const ay = Math.abs(v.y);
  const az = Math.abs(v.z);
  if (az > 0.85) return v.z > 0 ? "up" : "down";
  const yaw = (Math.atan2(v.y, v.x) * 180) / Math.PI;
  let name: string;
  if (ax >= ay) name = v.x > 0 ? "forward" : "backward";
  else name = v.y > 0 ? "left" : "right";
  if (Math.min(ax, ay) > 0.38) name = `${v.x > 0 ? "front" : "rear"}-${v.y > 0 ? "left" : "right"}`;
  return `${name} (yaw ${yaw.toFixed(0)}°)`;
}

function rateChecks(a: Analysis, out: Check[]): void {
  const rows: Row[] = [];
  const gapRows: Row[] = [];
  let periodicCount = 0;
  let bad = 0;
  for (const t of a.topics) {
    if (t.count === 0) continue;
    const r = rateStats(t);
    let status: Status = "info";
    if (r.periodic) {
      periodicCount++;
      const ratio = r.dropped / (r.n + r.dropped);
      if (ratio > 0.02 || r.maxGap > 5 * r.medianPeriod) status = "fail";
      else if (r.dropped > 0 || r.jitter > 0.15) status = "warn";
      else status = "pass";
      if (status !== "pass") bad++;
      for (const g of r.gaps) gapRows.push({ status: g.missed >= 3 ? "fail" : "warn", t: g.t, topic: t.topic, cells: [t.topic, fmt.t(g.t), fmt.ms(g.dt), `≈${g.missed}`] });
    }
    rows.push({
      status,
      topic: t.topic,
      cells: [
        t.topic,
        t.count,
        r.periodic ? fmt.hz(r.hz) : t.count > 1 ? `irregular (avg ${fmt.hz(r.meanHz)})` : "single message",
        r.periodic ? fmt.ms(r.medianPeriod) : "–",
        r.periodic ? fmt.pct(r.jitter) : "–",
        t.count > 1 ? fmt.ms(r.maxGap) : "–",
        r.periodic ? r.dropped : "–",
        r.base,
      ],
    });
  }
  out.push({
    id: "rate.consistency",
    category: "rate",
    title: "Frame rate is consistent per topic",
    status: worst(rows.map((r) => r.status), "info"),
    summary:
      periodicCount === 0
        ? "No periodic topics found."
        : bad === 0
          ? `All ${plural(periodicCount, "periodic topic")} hold a steady rate.`
          : `${bad} of ${plural(periodicCount, "periodic topic")} have dropped messages or unstable timing.`,
    columns: ["Topic", "Messages", "Rate", "Median period", "Jitter", "Largest gap", "Est. dropped", "Clock used"],
    rows,
    notes: [
      "Rate = 1 / median period. A gap is any interval longer than 1.5× the median; the number of missed messages is estimated from its length.",
      "Jitter = standard deviation of the period (gaps excluded) relative to the median. Warn above 15%.",
    ],
    tab: "timing",
  });
  gapRows.sort((x, y) => Number(y.cells[3]!.toString().slice(1)) - Number(x.cells[3]!.toString().slice(1)));
  out.push({
    id: "rate.gaps",
    category: "rate",
    title: "No bursts of dropped messages",
    status: gapRows.length === 0 ? (periodicCount ? "pass" : "info") : worst(gapRows.map((r) => r.status)),
    summary: gapRows.length === 0 ? "No gaps longer than 1.5× the normal period." : `${plural(gapRows.length, "gap")} found; the largest are listed.`,
    columns: ["Topic", "At", "Gap", "Missed"],
    rows: gapRows.slice(0, 40),
    tab: "timing",
  });

  // Sensors that start late or stop early compared to the file.
  const edgeRows: Row[] = [];
  for (const t of a.topics) {
    if (t.count < 2) continue;
    const r = rateStats(t);
    if (!r.periodic) continue;
    const slack = Math.max(1, 5 * r.medianPeriod);
    const late = t.log[0]!;
    const early = a.duration - t.log[t.count - 1]!;
    if (late > slack || early > slack) {
      edgeRows.push({
        status: "warn",
        topic: t.topic,
        t: late > slack ? late : t.log[t.count - 1]!,
        cells: [t.topic, late > slack ? `starts ${fmt.ms(late)} late` : "on time", early > slack ? `stops ${fmt.ms(early)} early` : "until the end"],
      });
    }
  }
  out.push({
    id: "rate.coverage",
    category: "rate",
    title: "Every sensor covers the whole recording",
    status: edgeRows.length ? "warn" : periodicCount ? "pass" : "info",
    summary: edgeRows.length ? `${plural(edgeRows.length, "topic")} start late or stop early.` : "All periodic topics run from the start to the end of the file.",
    columns: ["Topic", "Start", "End"],
    rows: edgeRows,
    tab: "timing",
  });
}

export interface StampStats {
  offset: number;
  spread: number;
  drift: number;
  zero: number;
  backwards: number;
  duplicates: number;
  absMedian: number;
}

export function stampStats(a: Analysis, t: TopicInfo): StampStats | undefined {
  if (!t.hasStamp) return undefined;
  const n = t.count;
  const diffs: number[] = [];
  let zero = 0;
  let backwards = 0;
  let duplicates = 0;
  let prev = NaN;
  for (let i = 0; i < n; i++) {
    const s = t.stamp[i]!;
    if (!Number.isFinite(s)) continue;
    if (s + a.t0Sec === 0) zero++;
    diffs.push(t.log[i]! - s);
    if (Number.isFinite(prev)) {
      if (s < prev) backwards++;
      else if (s === prev) duplicates++;
    }
    prev = s;
  }
  if (diffs.length === 0) return undefined;
  const sorted = sortedCopy(diffs);
  const k = Math.max(1, Math.floor(diffs.length / 10));
  const drift = diffs.length >= 20 ? median(diffs.slice(-k)) - median(diffs.slice(0, k)) : 0;
  const offset = quantile(sorted, 0.5);
  return {
    offset,
    spread: quantile(sorted, 0.95) - quantile(sorted, 0.05),
    drift,
    zero,
    backwards,
    duplicates,
    absMedian: a.t0Sec + median(t.log) - offset,
  };
}

function timeChecks(a: Analysis, out: Check[]): void {
  const year = (sec: number) => 1970 + sec / (365.25 * 86400);
  const logYear = year(a.t0Sec);
  const wallClockLog = logYear > 2005;

  const missing = a.topics.filter((t) => t.count > 0 && !t.hasStamp && isSensor(t));
  out.push({
    id: "time.present",
    category: "time",
    title: "Sensor messages carry their own timestamp",
    status: missing.length ? "warn" : "pass",
    summary: missing.length
      ? `${plural(missing.length, "sensor topic")} have no header stamp; only the recording time is known.`
      : "Every sensor topic has a header stamp.",
    columns: ["Topic", "Schema"],
    rows: missing.map((t) => ({ status: "warn" as Status, topic: t.topic, cells: [t.topic, t.schemaName] })),
  });

  const epochRows: Row[] = [];
  const refRows: Row[] = [];
  const orderRows: Row[] = [];
  const meaningRows: Row[] = [];
  for (const t of a.topics) {
    if (t.kind === "tf") continue;
    const s = stampStats(a, t);
    if (!s) continue;
    const y = year(s.absMedian);
    const epochBad = (wallClockLog && y < 2005) || Math.abs(s.offset) > 86400 * 30;
    if (epochBad || s.zero > 0) {
      epochRows.push({
        status: "fail",
        topic: t.topic,
        cells: [
          t.topic,
          s.zero > 0 ? `${s.zero} of ${t.count} stamps are exactly 0` : `stamps are around ${new Date(s.absMedian * 1000).toISOString().slice(0, 19)}Z`,
          `${fmt.ms(Math.abs(s.offset))} ${s.offset > 0 ? "behind" : "ahead of"} recording time`,
        ],
      });
    }
    if (!epochBad) {
      const r = rateStats(t);
      const period = r.periodic ? r.medianPeriod : 0.1;
      let status: Status = "pass";
      const why: string[] = [];
      if (Math.abs(s.offset) > 5) {
        status = "fail";
        why.push("different clock?");
      } else if (Math.abs(s.offset) > 0.5) {
        status = "warn";
        why.push("large offset");
      }
      if (s.offset < -0.02) {
        status = worst([status, "warn"]);
        why.push("stamped in the future");
      }
      if (Math.abs(s.drift) > Math.max(0.02, s.spread)) {
        status = worst([status, "warn"]);
        why.push("offset drifts");
      }
      if (s.spread > Math.max(0.1, 3 * period)) {
        status = worst([status, "warn"]);
        why.push("latency varies a lot");
      }
      refRows.push({ status, topic: t.topic, cells: [t.topic, fmt.ms(s.offset), fmt.ms(s.spread), fmt.ms(s.drift), why.join(", ") || "ok"] });
      if (isSensor(t)) {
        const atRecord = Math.abs(s.offset) < 0.0005 && s.spread < 0.001;
        meaningRows.push({
          status: "info",
          topic: t.topic,
          cells: [
            t.topic,
            atRecord
              ? "equals recording time: probably stamped on receipt, not at acquisition"
              : s.offset >= 0
                ? `${fmt.ms(s.offset)} before recording: acquisition / trigger time plus transport delay`
                : `${fmt.ms(-s.offset)} after recording: clocks disagree`,
          ],
        });
      }
    }
    if (s.backwards > 0 || s.duplicates > 0) {
      orderRows.push({
        status: s.backwards > 0 ? "fail" : "warn",
        topic: t.topic,
        cells: [t.topic, s.backwards, s.duplicates],
      });
    }
  }
  out.push({
    id: "time.epoch",
    category: "time",
    title: "Timestamps use a sane epoch (it is not 1 January 1970)",
    status: epochRows.length ? "fail" : "pass",
    summary: epochRows.length
      ? `${plural(epochRows.length, "topic")} have stamps that are zero or on a completely different epoch than the recording.`
      : `No zero or wrong-epoch stamps. Recording starts ${wallClockLog ? new Date(a.t0Sec * 1000).toISOString().slice(0, 19) + "Z" : `at t=${a.t0Sec.toFixed(1)} s (not wall-clock: simulation or boot time)`}.`,
    columns: ["Topic", "Problem", "Offset"],
    rows: epochRows,
    tab: "timing",
  });
  out.push({
    id: "time.reference",
    category: "time",
    title: "Sensors share a common time reference",
    status: worst(refRows.map((r) => r.status), refRows.length ? "pass" : "info"),
    summary: refRows.length
      ? (() => {
          const n = refRows.filter((r) => r.status !== "pass").length;
          return n ? `${plural(n, "topic")} disagree with the recording clock.` : "Header stamps of all topics agree with the recording clock.";
        })()
      : "No header stamps to compare.",
    columns: ["Topic", "Median (log − stamp)", "Spread p5–p95", "Drift over file", "Verdict"],
    rows: refRows,
    notes: [
      "log − stamp is the latency between the stamp inside the message and the time the recorder wrote it. A common clock gives small, stable, positive values.",
      "Drift compares the first and last 10% of the file: a steadily growing offset means two clocks running at different speeds.",
    ],
    tab: "timing",
  });
  out.push({
    id: "time.order",
    category: "time",
    title: "Timestamps never go backwards or repeat",
    status: worst(orderRows.map((r) => r.status)),
    summary: orderRows.length ? `${plural(orderRows.length, "topic")} have out-of-order or repeated stamps.` : "Header stamps increase strictly on every topic.",
    columns: ["Topic", "Backwards", "Repeated"],
    rows: orderRows,
    tab: "timing",
  });
  out.push({
    id: "time.meaning",
    category: "time",
    title: "What each timestamp represents",
    status: "info",
    summary: "Trigger, receive, publish or record time? Compare the header stamp with the recording time per sensor.",
    columns: ["Topic", "Header stamp looks like"],
    rows: meaningRows,
    notes: (() => {
      let same = 0;
      let zero = 0;
      let total = 0;
      for (const t of a.topics) {
        for (let i = 0; i < t.count; i += 16) {
          total++;
          if (t.pub[i]! + a.t0Sec === 0) zero++;
          else if (t.pub[i] === t.log[i]) same++;
        }
      }
      if (total === 0) return [];
      if (zero > total * 0.9) return ["MCAP publish_time is not filled in (0); only log_time is usable."];
      if (same > total * 0.9) return ["MCAP publish_time equals log_time: the recorder does not distinguish publish and record time."];
      return ["MCAP publish_time and log_time differ, so both publish and record time are available."];
    })(),
  });

  // Phase between sensors of the same rate.
  const sensors = a.topics.filter((t) => (t.kind === "image" || t.kind === "cloud" || t.kind === "video") && t.count >= 10 && rateStats(t).periodic);
  const syncRows: Row[] = [];
  for (let i = 0; i < sensors.length && syncRows.length < 30; i++) {
    for (let j = i + 1; j < sensors.length && syncRows.length < 30; j++) {
      const A = rateStats(sensors[i]!);
      const B = rateStats(sensors[j]!);
      if (A.base !== B.base) continue;
      if (Math.abs(A.hz - B.hz) / Math.max(A.hz, B.hz) > 0.05) continue;
      const diffs: number[] = [];
      let k = 0;
      for (let m = 0; m < A.times.length; m++) {
        const ta = A.times[m]!;
        while (k + 1 < B.times.length && Math.abs(B.times[k + 1]! - ta) <= Math.abs(B.times[k]! - ta)) k++;
        const d = B.times[k]! - ta;
        if (Math.abs(d) < A.medianPeriod) diffs.push(d);
      }
      if (diffs.length < 5) continue;
      const sorted = sortedCopy(diffs);
      const med = quantile(sorted, 0.5);
      const spread = quantile(sorted, 0.95) - quantile(sorted, 0.05);
      const locked = spread < Math.max(0.002, 0.05 * A.medianPeriod);
      syncRows.push({
        status: locked ? "pass" : "warn",
        cells: [sensors[i]!.topic, sensors[j]!.topic, fmt.ms(med), fmt.ms(spread), locked ? (Math.abs(med) < 0.002 ? "captured together" : "fixed phase offset") : "free-running: phase wanders"],
      });
    }
  }
  out.push({
    id: "time.sync",
    category: "time",
    title: "Cameras and lidars are synchronised with each other",
    status: syncRows.length ? worst(syncRows.map((r) => r.status)) : "info",
    summary: syncRows.length
      ? `${syncRows.filter((r) => r.status === "pass").length} of ${plural(syncRows.length, "sensor pair")} keep a fixed phase (${rateStats(sensors[0]!).base}).`
      : "Fewer than two cameras/lidars with the same rate.",
    columns: ["Sensor A", "Sensor B", "Median offset", "Spread", "Verdict"],
    rows: syncRows,
    notes: ["For every message of A the nearest message of B is taken. Hardware-triggered sensors show a constant offset; free-running sensors show a spread close to one period."],
    tab: "overlay",
  });
}

function calibChecks(a: Analysis, out: Check[]): void {
  const images = a.topics.filter((t) => t.kind === "image" && t.count > 0);
  const rows: Row[] = [];
  for (const img of images) {
    const ci = matchCamInfo(a, img);
    if (!ci?.caminfo) {
      rows.push({ status: "fail", topic: img.topic, cells: [img.topic, "–", "no CameraInfo / CameraCalibration topic found"] });
      continue;
    }
    const c = ci.caminfo.first;
    const problems: string[] = [];
    let status: Status = "pass";
    const fx = c.K[0] ?? 0;
    const fy = c.K[4] ?? 0;
    const cx = c.K[2] ?? 0;
    const cy = c.K[5] ?? 0;
    if (!(fx > 0) || !(fy > 0)) {
      status = "fail";
      problems.push("K is empty: camera is not calibrated");
    } else {
      if (c.width > 0 && (Math.abs(cx - c.width / 2) > c.width * 0.2 || Math.abs(cy - c.height / 2) > c.height * 0.2)) {
        status = "warn";
        problems.push(`principal point (${cx.toFixed(0)}, ${cy.toFixed(0)}) is far from the image centre`);
      }
      if (Math.abs(fx - fy) / fx > 0.1) {
        status = "warn";
        problems.push("fx and fy differ by more than 10%");
      }
      if (fx === Math.round(fx) && cx === Math.round(cx) && cy === Math.round(cy) && c.D.every((d) => d === 0)) {
        status = worst([status, "warn"]);
        problems.push("round numbers and no distortion: nominal values rather than a calibration?");
      } else if (c.D.length === 0 || c.D.every((d) => d === 0)) {
        if (!/rect/.test(img.topic)) problems.push("no distortion coefficients (fine if the image is already rectified)");
      }
    }
    const size = [...(img.image?.sizes ?? [])][0];
    if (size && c.width > 0 && size !== `${c.width}x${c.height}`) {
      status = "fail";
      problems.push(`calibrated for ${c.width}x${c.height} but images are ${size}`);
    }
    if (ci.caminfo.changed) {
      status = worst([status, "warn"]);
      problems.push("intrinsics change during the recording");
    }
    if (img.frameId && c.frameId && img.frameId !== c.frameId) {
      status = worst([status, "warn"]);
      problems.push(`frame mismatch: image "${img.frameId}" vs info "${c.frameId}"`);
    }
    rows.push({
      status,
      topic: img.topic,
      cells: [img.topic, ci.topic, problems.join("; ") || `fx=${fx.toFixed(1)} fy=${fy.toFixed(1)} cx=${cx.toFixed(1)} cy=${cy.toFixed(1)}, ${c.model || "no model"} D=[${c.D.slice(0, 5).map((d) => d.toFixed(3)).join(", ")}]`],
    });
  }
  out.push({
    id: "calib.intrinsics",
    category: "calib",
    title: "Camera intrinsics are stored with the data",
    status: images.length ? worst(rows.map((r) => r.status)) : "info",
    summary: images.length
      ? (() => {
          const bad = rows.filter((r) => r.status !== "pass").length;
          return bad ? `${bad} of ${plural(images.length, "camera")} have missing or suspicious intrinsics.` : `All ${plural(images.length, "camera")} come with plausible intrinsics.`;
        })()
      : "No image topics.",
    columns: ["Image topic", "Calibration topic", "Result"],
    rows,
    tab: "overlay",
  });

  // Transform tree
  const tf = a.tf;
  const frames = tf.frames();
  const roots = tf.roots();
  const tfRows: Row[] = [];
  let tfStatus: Status = "pass";
  if (frames.length === 0) {
    tfStatus = a.topics.some(isSensor) ? "fail" : "info";
  } else {
    if (roots.length > 1) {
      tfStatus = "warn";
      tfRows.push({ status: "warn", cells: ["Tree", `${roots.length} disconnected trees with roots: ${roots.join(", ")}`] });
    }
    for (const [child, n] of tf.badQuaternions) {
      tfStatus = "fail";
      tfRows.push({ status: "fail", cells: [child, `${n} transform(s) with a non-unit quaternion`] });
    }
    for (const [child, e] of tf.edges) {
      if (e.parentChanges > 0) {
        tfStatus = worst([tfStatus, "warn"]);
        tfRows.push({ status: "warn", cells: [child, `parent frame changes ${e.parentChanges} times (two publishers fighting?)`] });
      }
    }
  }
  const sensorFrames = new Map<string, string[]>();
  for (const t of a.topics) {
    if (!isSensor(t) || t.count === 0 || t.kind === "video") continue;
    if (t.frameId == undefined) continue;
    const list = sensorFrames.get(t.frameId) ?? [];
    list.push(t.topic);
    sensorFrames.set(t.frameId, list);
  }
  const base = pickBaseFrame(tf);
  for (const [frame, topics] of sensorFrames) {
    if (frame === "") {
      tfStatus = "fail";
      tfRows.push({ status: "fail", cells: [topics.join(", "), "empty frame_id"] });
    } else if (frames.length > 0 && !frames.includes(frame)) {
      tfStatus = "fail";
      tfRows.push({ status: "fail", cells: [frame, `not in the transform tree (used by ${topics.join(", ")})`] });
    } else if (base != undefined && frame !== base && frames.includes(frame)) {
      const m = tf.lookup(base, frame, a.duration / 2);
      if (!m) {
        tfStatus = "fail";
        tfRows.push({ status: "fail", cells: [frame, `not connected to ${base}`] });
      } else {
        const p = new Vector3().setFromMatrixPosition(m);
        const q = new Quaternion().setFromRotationMatrix(m);
        if (p.length() < 1e-9 && Math.abs(Math.abs(q.w) - 1) < 1e-9) {
          tfStatus = worst([tfStatus, "warn"]);
          tfRows.push({ status: "warn", cells: [frame, `identity transform to ${base}: placeholder extrinsics?`] });
        }
      }
    }
  }
  out.push({
    id: "calib.tf",
    category: "calib",
    title: "Extrinsics: every sensor is in one transform tree",
    status: tfStatus,
    summary:
      frames.length === 0
        ? "No transforms in the file: sensors cannot be related to each other."
        : tfRows.length
          ? `${plural(frames.length, "frame")}, ${plural(tfRows.length, "problem")}.`
          : `${plural(frames.length, "frame")} in one tree rooted at "${roots[0]}"; all ${plural(sensorFrames.size, "sensor frame")} are connected.`,
    columns: ["Frame", "Problem"],
    rows: tfRows,
    tab: "frames",
  });
}

function coordChecks(a: Analysis, out: Check[]): void {
  const tf = a.tf;
  const base = pickBaseFrame(tf);
  const mid = a.duration / 2;

  // Gravity direction from the IMU.
  const imuRows: Row[] = [];
  for (const t of a.topics) {
    if (t.kind !== "imu" || !t.imu || t.imu.n < 5) continue;
    const g = new Vector3(...t.imu.meanA);
    const mag = g.length();
    let where = t.frameId || "sensor frame";
    if (base && t.frameId && tf.has(t.frameId)) {
      const m = tf.lookup(base, t.frameId, mid);
      if (m) {
        g.transformDirection(m).multiplyScalar(mag);
        where = base;
      }
    }
    let status: Status = "pass";
    let verdict: string;
    if (mag < 0.5) {
      status = "warn";
      verdict = "no gravity in the signal (gravity-compensated, or acceleration not filled in)";
    } else if (Math.abs(mag - 1) < 0.15) {
      status = "warn";
      verdict = "magnitude ≈ 1: acceleration is in g, not m/s²";
    } else {
      const axes = ["x", "y", "z"];
      const comp = [g.x, g.y, g.z];
      const k = comp.map(Math.abs).indexOf(Math.max(...comp.map(Math.abs)));
      const axis = `${comp[k]! > 0 ? "+" : "−"}${axes[k]}`;
      if (k === 2 && comp[2]! > 0) verdict = `gravity reaction on +z: z-up (ROS REP-103 / ISO 8855)`;
      else {
        status = "warn";
        verdict = `gravity reaction on ${axis}: not a z-up frame${k === 2 ? " (z-down, e.g. NED/aerospace)" : ""}`;
      }
      if (Math.abs(mag - 9.81) > 0.8) {
        status = "warn";
        verdict += `; magnitude ${mag.toFixed(2)} m/s² is off from 9.81`;
      }
    }
    imuRows.push({ status, topic: t.topic, cells: [t.topic, where, `(${g.x.toFixed(2)}, ${g.y.toFixed(2)}, ${g.z.toFixed(2)})`, verdict] });
  }
  out.push({
    id: "coords.gravity",
    category: "coords",
    title: "IMU axes: which way is up?",
    status: imuRows.length ? worst(imuRows.map((r) => r.status)) : "info",
    summary: imuRows.length ? imuRows.map((r) => r.cells[3]).join(" · ") : "No IMU topic.",
    columns: ["Topic", "Expressed in", "Mean acceleration", "Verdict"],
    rows: imuRows,
    tab: "frames",
  });

  // Sensor placement against names.
  const rows: Row[] = [];
  if (base) {
    for (const t of a.topics) {
      if ((t.kind !== "image" && t.kind !== "cloud") || !t.frameId || !tf.has(t.frameId) || t.count === 0) continue;
      const m = tf.lookup(base, t.frameId, mid);
      if (!m) continue;
      const p = new Vector3().setFromMatrixPosition(m);
      const x = new Vector3();
      const y = new Vector3();
      const z = new Vector3();
      m.extractBasis(x, y, z);
      const name = `${t.topic} ${t.frameId}`.toLowerCase();
      const problems: string[] = [];
      let status: Status = "pass";
      let looks = "–";
      if (t.kind === "image") {
        looks = describeDirection(z);
        if (z.z > 0.85 && x.x > 0.85) {
          status = "warn";
          problems.push("frame is x-forward, not an optical frame (z forward, x right, y down): projections will be wrong");
        } else if (Math.abs(z.z) < 0.8 && y.z > 0.3) {
          status = "warn";
          problems.push("image 'down' axis points up: camera is upside down or the frame is not an optical frame");
        }
        const yaw = Math.atan2(z.y, z.x);
        if (Math.abs(z.z) < 0.8) {
          if (/front|forward/.test(name) && !/left|right/.test(name) && Math.abs(yaw) > Math.PI / 2) {
            status = "fail";
            problems.push("named front but looks backward");
          }
          if (/rear|back/.test(name) && !/left|right|background/.test(name) && Math.abs(yaw) < Math.PI / 2) {
            status = "fail";
            problems.push("named rear/back but looks forward");
          }
        }
      }
      const side = Math.abs(p.y) > 0.02 ? Math.sign(p.y) : t.kind === "image" && Math.abs(z.y) > 0.25 ? Math.sign(z.y) : 0;
      const sideSource = Math.abs(p.y) > 0.02 ? "is mounted on" : "looks to";
      if (side !== 0) {
        if (/left/.test(name) && !/right/.test(name) && side < 0) {
          status = "fail";
          problems.push(`named left but ${sideSource} the right (y < 0 in ${base})`);
        }
        if (/right/.test(name) && !/left/.test(name) && side > 0) {
          status = "fail";
          problems.push(`named right but ${sideSource} the left (y > 0 in ${base})`);
        }
      }
      rows.push({
        status,
        topic: t.topic,
        cells: [t.topic, t.frameId, `(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})`, looks, problems.join("; ") || "ok"],
      });
    }
  }
  out.push({
    id: "coords.placement",
    category: "coords",
    title: "Sensors are where their names say (left/right, front/rear, right side up)",
    status: rows.length ? worst(rows.map((r) => r.status)) : "info",
    summary: rows.length
      ? (() => {
          const bad = rows.filter((r) => r.status !== "pass").length;
          return bad ? `${plural(bad, "sensor")} contradict their name or the optical-frame convention.` : `${plural(rows.length, "sensor")} placed consistently with their names, assuming ${base} is x-forward, y-left, z-up.`;
        })()
      : "Needs camera/lidar frames connected to a base frame.",
    columns: ["Topic", "Frame", `Position in ${base ?? "base"}`, "Looks", "Result"],
    rows,
    tab: "frames",
  });

  // Direction of travel in the body frame.
  const motionRows: Row[] = [];
  for (const t of a.topics) {
    const p = t.pose;
    if (!p || p.t.length < 10) continue;
    let fwd = 0;
    let lat = 0;
    let total = 0;
    let identity = true;
    let last = 0;
    const q = new Quaternion();
    const d = new Vector3();
    for (let i = 1; i < p.t.length; i++) {
      d.set(p.xyz[i * 3]! - p.xyz[last * 3]!, p.xyz[i * 3 + 1]! - p.xyz[last * 3 + 1]!, p.xyz[i * 3 + 2]! - p.xyz[last * 3 + 2]!);
      const len = d.length();
      if (len < 0.25) continue;
      if (len > 20) {
        last = i;
        continue;
      }
      q.set(p.q[last * 4]!, p.q[last * 4 + 1]!, p.q[last * 4 + 2]!, p.q[last * 4 + 3]!);
      if (Math.abs(q.x) + Math.abs(q.y) + Math.abs(q.z) > 1e-6) identity = false;
      if (q.lengthSq() < 0.5) q.identity();
      d.applyQuaternion(q.normalize().invert());
      fwd += d.x;
      lat += d.y;
      total += len;
      last = i;
    }
    if (total < 2) continue;
    let status: Status = "pass";
    let verdict: string;
    if (identity) {
      status = "warn";
      verdict = "orientation is never filled in";
    } else if (fwd / total > 0.7) verdict = "moves along +x of its own frame (x-forward)";
    else if (fwd / total < -0.7) {
      status = "warn";
      verdict = "moves along −x: driving in reverse all the time, or the x axis points backwards";
    } else if (Math.abs(lat / total) > 0.7) {
      status = "warn";
      verdict = `moves along ${lat > 0 ? "+" : "−"}y: body frame is not x-forward`;
    } else {
      status = "info";
      verdict = "no dominant direction of travel";
    }
    motionRows.push({ status, topic: t.topic, cells: [t.topic, `${p.frameId || "?"} → ${p.childFrameId || "?"}`, fmt.m(total), verdict] });
  }
  out.push({
    id: "coords.motion",
    category: "coords",
    title: "The robot drives along its own x axis",
    status: motionRows.length ? worst(motionRows.map((r) => r.status), "info") : "info",
    summary: motionRows.length ? motionRows.map((r) => r.cells[3]).filter((v, i, arr) => arr.indexOf(v) === i).join(" · ") : "No pose/odometry topic with enough motion.",
    columns: ["Topic", "Frames", "Distance used", "Verdict"],
    rows: motionRows,
    tab: "trajectory",
  });
}

function cameraChecks(a: Analysis, out: Check[]): void {
  const images = a.topics.filter((t) => t.kind === "image" && t.count > 0);
  const blurRows: Row[] = [];
  const expRows: Row[] = [];
  const frozenRows: Row[] = [];
  const occRows: Row[] = [];
  for (const t of images) {
    const im = t.image;
    if (!im || im.samples.length === 0) {
      blurRows.push({ status: "warn", topic: t.topic, cells: [t.topic, "–", "–", im?.error ? `cannot decode: ${im.error}` : "no frames decoded"] });
      continue;
    }
    const sharp = im.samples.map((s) => s.sharpness);
    const med = median(sharp);
    const soft = im.samples.filter((s) => s.sharpness < 0.4 * med);
    blurRows.push({
      status: soft.length > im.samples.length * 0.05 ? "warn" : "pass",
      topic: t.topic,
      t: soft[0]?.t,
      cells: [
        t.topic,
        med.toFixed(1),
        Math.min(...sharp).toFixed(1),
        soft.length ? `${soft.length} of ${im.samples.length} sampled frames far softer than usual, first at ${fmt.t(soft[0]!.t)}` : "stable",
      ],
    });

    const mean = median(im.samples.map((s) => s.mean));
    const dark = median(im.samples.map((s) => s.dark));
    const bright = median(im.samples.map((s) => s.bright));
    const problems: string[] = [];
    if (mean < 30) problems.push("under-exposed");
    if (mean > 220) problems.push("over-exposed");
    if (dark > 0.3) problems.push(`${fmt.pct(dark)} of pixels crushed to black`);
    if (bright > 0.3) problems.push(`${fmt.pct(bright)} of pixels blown out`);
    const worstFrame = im.samples.reduce((x, y) => (Math.abs(y.mean - 128) > Math.abs(x.mean - 128) ? y : x));
    const outliers = im.samples.filter((s) => s.mean < 12 || s.mean > 243);
    if (outliers.length && !problems.length) problems.push(`${plural(outliers.length, "sampled frame")} almost entirely black or white, e.g. at ${fmt.t(outliers[0]!.t)}`);
    expRows.push({
      status: problems.length ? "warn" : "pass",
      topic: t.topic,
      t: worstFrame.t,
      cells: [t.topic, mean.toFixed(0), fmt.pct(dark), fmt.pct(bright), problems.join("; ") || "ok"],
    });

    const sizes = [...im.sizes];
    if (im.repeated > 0 || sizes.length > 1) {
      frozenRows.push({
        status: im.repeated > 0 ? "fail" : "warn",
        topic: t.topic,
        cells: [t.topic, im.repeated, sizes.join(", "), im.repeated > 0 ? "identical consecutive frames: frozen driver or re-published image" : "resolution changes during the recording"],
      });
    }

    // Cells of the image that never show texture.
    const cells = GRID_W * GRID_H;
    let flat = 0;
    const flatCells: number[] = [];
    for (let c = 0; c < cells; c++) {
      let low = 0;
      for (const s of im.samples) if (s.cellStd[c]! < 2.5) low++;
      if (low >= im.samples.length * 0.9) {
        flat++;
        flatCells.push(c);
      }
    }
    const frac = flat / cells;
    occRows.push({
      status: frac > 0.25 ? "warn" : "pass",
      topic: t.topic,
      cells: [t.topic, fmt.pct(frac), frac > 0 ? `rows ${[...new Set(flatCells.map((c) => Math.floor(c / GRID_W) + 1))].join(",")} of ${GRID_H}` : "–", frac > 0.25 ? "large area never shows texture: covered lens, bodywork, or featureless sky" : "ok"],
    });
  }
  const none = images.length === 0;
  const count = (rows: Row[]) => rows.filter((r) => r.status !== "pass").length;
  out.push({
    id: "camera.blur",
    category: "camera",
    title: "Images are sharp",
    status: none ? "info" : worst(blurRows.map((r) => r.status)),
    summary: none ? "No image topics." : count(blurRows) ? `${plural(count(blurRows), "camera")} have blurry frames.` : "Sharpness is stable on every camera.",
    columns: ["Topic", "Median sharpness", "Minimum", "Result"],
    rows: blurRows,
    notes: ["Sharpness = variance of the Laplacian on a frame scaled to 480 px wide; about 120 frames per camera are sampled. Frames below 40% of the camera's own median are flagged."],
    tab: "cameras",
  });
  out.push({
    id: "camera.exposure",
    category: "camera",
    title: "Images are well exposed",
    status: none ? "info" : worst(expRows.map((r) => r.status)),
    summary: none ? "No image topics." : count(expRows) ? `${plural(count(expRows), "camera")} have exposure problems.` : "No camera is under- or over-exposed.",
    columns: ["Topic", "Median brightness (0–255)", "Black pixels", "White pixels", "Result"],
    rows: expRows,
    tab: "cameras",
  });
  out.push({
    id: "camera.frozen",
    category: "camera",
    title: "No frozen frames, constant resolution",
    status: none ? "info" : worst(frozenRows.map((r) => r.status)),
    summary: none ? "No image topics." : frozenRows.length ? `${plural(frozenRows.length, "camera")} repeat frames or change resolution.` : "Every frame differs from the previous one and the resolution is constant.",
    columns: ["Topic", "Repeated frames", "Resolutions", "Result"],
    rows: frozenRows,
    tab: "cameras",
  });
  out.push({
    id: "camera.occlusion",
    category: "camera",
    title: "Nothing permanently blocks the view",
    status: none ? "info" : worst(occRows.map((r) => r.status)),
    summary: none ? "No image topics." : count(occRows) ? `${plural(count(occRows), "camera")} have a large region without any texture for the whole recording.` : "No large permanently featureless regions.",
    columns: ["Topic", "Area without texture", "Where", "Result"],
    rows: occRows,
    notes: [`The image is split into a ${GRID_W}×${GRID_H} grid; a cell counts as blocked when its local contrast stays near zero in 90% of the sampled frames.`],
    tab: "cameras",
  });
}

function lidarChecks(a: Analysis, out: Check[]): void {
  const clouds = a.topics.filter((t) => t.kind === "cloud" && t.cloud && t.cloud.samples.length > 0);
  const countRows: Row[] = [];
  const sectorRows: Row[] = [];
  const rangeRows: Row[] = [];
  for (const t of clouds) {
    const s = t.cloud!.samples;
    const valid = s.map((x) => x.valid);
    const med = median(valid);
    const low = s.filter((x) => x.valid < 0.7 * med);
    const invalid = median(s.map((x) => (x.total > 0 ? 1 - x.valid / x.total : 0)));
    const k = Math.max(1, Math.floor(s.length / 5));
    const trend = s.length >= 10 ? median(valid.slice(-k)) / median(valid.slice(0, k)) - 1 : 0;
    const problems: string[] = [];
    if (low.length) problems.push(`${plural(low.length, "sampled scan")} below 70% of the usual count, first at ${fmt.t(low[0]!.t)}`);
    if (trend < -0.2) problems.push(`returns fall ${fmt.pct(-trend)} from start to end: getting dirty?`);
    if (med === 0) problems.push("scans are empty");
    countRows.push({
      status: med === 0 ? "fail" : problems.length ? "warn" : "pass",
      topic: t.topic,
      t: low[0]?.t,
      cells: [t.topic, Math.round(med), Math.min(...valid), fmt.pct(invalid), problems.join("; ") || "stable"],
    });

    rangeRows.push({
      status: "info",
      topic: t.topic,
      cells: [t.topic, fmt.m(median(s.map((x) => x.rangeP50))), fmt.m(median(s.map((x) => x.rangeP95))), fmt.m(Math.max(...s.map((x) => x.rangeMax)))],
    });

    // Azimuth coverage: permanently blind sectors, and sectors that lose their returns for a while.
    const deg = 360 / SECTORS;
    const sectorMed = new Float64Array(SECTORS);
    for (let i = 0; i < SECTORS; i++) sectorMed[i] = median(s.map((x) => x.sectors[i]!));
    const typical = median(Array.from(sectorMed).filter((v) => v > 0));
    const ranges = (flags: boolean[]) => {
      const outR: string[] = [];
      let n = 0;
      for (let i = 0; i < SECTORS; i++) {
        if (!flags[i]) continue;
        n++;
        let j = i;
        while (j + 1 < SECTORS && flags[j + 1]) j++;
        n += j - i;
        outR.push(`${(i * deg - 180).toFixed(0)}° to ${((j + 1) * deg - 180).toFixed(0)}°`);
        i = j;
      }
      return { text: outR.join(", "), n };
    };
    const blind = ranges(Array.from(sectorMed, (v) => v < 0.05 * typical));
    if (blind.n > 0 && blind.n < SECTORS) {
      sectorRows.push({
        status: blind.n * deg > 200 ? "info" : "warn",
        topic: t.topic,
        cells: [t.topic, "whole recording", blind.text, blind.n * deg > 200 ? "limited field of view (solid-state lidar?)" : "no returns: blocked by the robot, or a dirty window"],
      });
    }
    const lostFlags = new Array<boolean>(SECTORS).fill(false);
    let firstLost = NaN;
    let lostScans = 0;
    for (const x of s) {
      let any = 0;
      for (let i = 0; i < SECTORS; i++) {
        if (sectorMed[i]! >= 0.3 * typical && x.sectors[i]! < 0.2 * sectorMed[i]!) {
          any++;
        }
      }
      if (any >= 2 && any < SECTORS * 0.9) {
        lostScans++;
        if (Number.isNaN(firstLost)) firstLost = x.t;
        for (let i = 0; i < SECTORS; i++) if (sectorMed[i]! >= 0.3 * typical && x.sectors[i]! < 0.2 * sectorMed[i]!) lostFlags[i] = true;
      }
    }
    if (lostScans >= Math.max(2, s.length * 0.03)) {
      sectorRows.push({
        status: "warn",
        topic: t.topic,
        t: firstLost,
        cells: [t.topic, `${plural(lostScans, "sampled scan")}, first at ${fmt.t(firstLost)}`, ranges(lostFlags).text, "sector loses its returns for part of the recording: blocked or dirty"],
      });
    }
  }
  const none = clouds.length === 0;
  out.push({
    id: "lidar.count",
    category: "lidar",
    title: "Point count per scan is stable",
    status: none ? "info" : worst(countRows.map((r) => r.status)),
    summary: none ? "No point cloud topics." : countRows.some((r) => r.status !== "pass") ? "Some scans return far fewer points than usual." : `Stable point counts on ${plural(clouds.length, "lidar")}.`,
    columns: ["Topic", "Median valid points", "Minimum", "Invalid (NaN / zero)", "Result"],
    rows: countRows,
    tab: "lidar",
  });
  out.push({
    id: "lidar.sectors",
    category: "lidar",
    title: "No blocked or dirty sectors",
    status: none ? "info" : worst(sectorRows.map((r) => r.status)),
    summary: none ? "No point cloud topics." : sectorRows.length ? `${plural(sectorRows.length, "finding")} in the azimuth coverage.` : "Returns in every direction for the whole recording.",
    columns: ["Topic", "When", "Azimuth (0° = +x, counter-clockwise)", "Result"],
    rows: sectorRows,
    notes: [`Returns are counted in ${SECTORS} azimuth sectors of ${360 / SECTORS}° in the sensor frame, on about 240 scans per lidar.`],
    tab: "lidar",
  });
  out.push({
    id: "lidar.range",
    category: "lidar",
    title: "Know your limitations: usable range",
    status: "info",
    summary: none ? "No point cloud topics." : "Typical and maximum distance of the returns per lidar.",
    columns: ["Topic", "Median range", "95% of points within", "Farthest return"],
    rows: rangeRows,
    tab: "lidar",
  });
}

export interface Track {
  topic: string;
  kind: "pose" | "gps";
  t: Float64Array;
  /** x, y pairs in metres */
  xy: Float64Array;
  jumps: { t: number; d: number; i: number }[];
  length: number;
}

const trackCache = new WeakMap<TopicInfo, Track>();

export function trackOf(t: TopicInfo): Track | undefined {
  let tr = trackCache.get(t);
  if (tr) return tr;
  let time: Float64Array;
  let xy: Float64Array;
  if (t.pose && t.pose.t.length > 1) {
    time = t.pose.t;
    xy = new Float64Array(time.length * 2);
    for (let i = 0; i < time.length; i++) {
      xy[i * 2] = t.pose.xyz[i * 3]!;
      xy[i * 2 + 1] = t.pose.xyz[i * 3 + 1]!;
    }
  } else if (t.gps && t.gps.t.length > 1) {
    time = t.gps.t;
    xy = llaToLocal(t.gps.lla);
  } else return undefined;
  const n = time.length;
  const steps = new Float64Array(n - 1);
  const speeds: number[] = [];
  let length = 0;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(xy[i * 2]! - xy[i * 2 - 2]!, xy[i * 2 + 1]! - xy[i * 2 - 1]!);
    steps[i - 1] = d;
    const dt = time[i]! - time[i - 1]!;
    if (dt > 0 && Number.isFinite(d)) speeds.push(d / dt);
  }
  const medSpeed = median(speeds);
  const minStep = t.gps ? 10 : 1;
  const jumps: Track["jumps"] = [];
  for (let i = 1; i < n; i++) {
    const d = steps[i - 1]!;
    if (!Number.isFinite(d)) continue;
    const dt = Math.max(1e-6, time[i]! - time[i - 1]!);
    if (d > minStep && d / dt > 10 * ((Number.isFinite(medSpeed) ? medSpeed : 0) + 0.5)) jumps.push({ t: time[i]!, d, i });
    else length += d;
  }
  tr = { topic: t.topic, kind: t.pose ? "pose" : "gps", t: time, xy, jumps, length };
  trackCache.set(t, tr);
  return tr;
}

function runChecksFor(a: Analysis, out: Check[]): void {
  const rows: Row[] = [];
  const jumpRows: Row[] = [];
  for (const t of a.topics) {
    const tr = trackOf(t);
    if (!tr) continue;
    const n = tr.t.length;
    const sx = tr.xy[0]!;
    const sy = tr.xy[1]!;
    const ex = tr.xy[n * 2 - 2]!;
    const ey = tr.xy[n * 2 - 1]!;
    const where =
      tr.kind === "gps"
        ? `${t.gps!.lla[0]!.toFixed(6)}, ${t.gps!.lla[1]!.toFixed(6)} → ${t.gps!.lla[n * 3 - 3]!.toFixed(6)}, ${t.gps!.lla[n * 3 - 2]!.toFixed(6)}`
        : `(${sx.toFixed(2)}, ${sy.toFixed(2)}) → (${ex.toFixed(2)}, ${ey.toFixed(2)})`;
    rows.push({ status: "info", topic: t.topic, cells: [t.topic, where, fmt.m(tr.length), fmt.m(Math.hypot(ex - sx, ey - sy))] });
    for (const j of tr.jumps.slice(0, 10)) {
      jumpRows.push({ status: "fail", topic: t.topic, t: j.t, cells: [t.topic, fmt.t(j.t), fmt.m(j.d)] });
    }
  }
  out.push({
    id: "run.jumps",
    category: "run",
    title: "The robot does not teleport",
    status: rows.length === 0 ? "info" : jumpRows.length ? "fail" : "pass",
    summary: rows.length === 0 ? "No pose, odometry or GPS topic." : jumpRows.length ? `${plural(jumpRows.length, "position jump")}: localisation reset or data dropped.` : "Position is continuous on every pose and GPS topic.",
    columns: ["Topic", "At", "Jump"],
    rows: jumpRows,
    notes: ["A jump is a step of more than 1 m (10 m for GPS) at over ten times the typical speed."],
    tab: "trajectory",
  });
  out.push({
    id: "run.ends",
    category: "run",
    title: "Where the run starts and ends",
    status: "info",
    summary: rows.length === 0 ? "No pose, odometry or GPS topic." : "Drop the previous or next run as well to check that this one starts where the last one ended.",
    columns: ["Topic", "Start → end", "Distance travelled", "Start-to-end distance"],
    rows,
    tab: "trajectory",
  });
}

/** Compare the end of every run with the start of the next one. */
export function continuityCheck(runs: Analysis[]): Check | undefined {
  if (runs.length < 2) return undefined;
  const sorted = [...runs].sort((x, y) => x.t0Sec - y.t0Sec);
  const rows: Row[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const next = sorted[i]!;
    const gap = next.t0Sec - (prev.t0Sec + prev.duration);
    let compared = false;
    for (const t of next.topics) {
      const p = prev.byTopic.get(t.topic);
      if (!p) continue;
      let d: number;
      if (t.pose && p.pose && t.pose.t.length && p.pose.t.length) {
        const n = p.pose.t.length;
        d = Math.hypot(t.pose.xyz[0]! - p.pose.xyz[n * 3 - 3]!, t.pose.xyz[1]! - p.pose.xyz[n * 3 - 2]!);
      } else if (t.gps && p.gps && t.gps.t.length && p.gps.t.length) {
        const n = p.gps.t.length;
        const pair = llaToLocal(Float64Array.of(p.gps.lla[n * 3 - 3]!, p.gps.lla[n * 3 - 2]!, 0, t.gps.lla[0]!, t.gps.lla[1]!, 0));
        d = Math.hypot(pair[2]!, pair[3]!);
      } else continue;
      compared = true;
      const limit = t.gps ? 10 : 2;
      rows.push({
        status: d > limit ? "warn" : "pass",
        cells: [`${prev.name} → ${next.name}`, t.topic, fmt.ms(gap), fmt.m(d), d > limit ? "starts somewhere else: a run in between is missing, or localisation was reset" : "starts where the previous run ended"],
      });
    }
    if (!compared) rows.push({ status: "info", cells: [`${prev.name} → ${next.name}`, "–", fmt.ms(gap), "–", "no pose or GPS topic in common"] });
  }
  return {
    id: "run.continuity",
    category: "run",
    title: "Each run starts where the previous one ended",
    status: worst(rows.map((r) => r.status), "info"),
    summary: rows.some((r) => r.status === "warn") ? "At least one run starts away from where the previous one ended." : "Consecutive runs line up.",
    columns: ["Runs", "Topic", "Time between runs", "Distance", "Result"],
    rows,
    tab: "trajectory",
  };
}

function artifactChecks(a: Analysis, out: Check[]): void {
  const info = a.info;
  const rows: Row[] = [];
  const hay: string[] = [];
  for (const m of info.metadata) {
    rows.push({ status: "info", cells: ["metadata", m.name, m.entries.map(([k, v]) => `${k}=${v.length > 60 ? v.slice(0, 57) + "…" : v}`).join(", ") || "(empty)"] });
    hay.push(m.name, ...m.entries.flat());
  }
  for (const at of info.attachments) {
    rows.push({ status: "info", cells: ["attachment", at.name, `${at.mediaType || "unknown type"}, ${fmt.bytes(at.size)}`] });
    hay.push(at.name);
  }
  const text = hay.join(" ").toLowerCase();
  const hasCode = /git|commit|sha|revision|version|distro|build/.test(text);
  const hasCalib = /calib|extrinsic|intrinsic|urdf/.test(text) || a.topics.some((t) => t.kind === "caminfo" && t.count > 0) || a.tf.frames().length > 0;
  const hasConfig = /config|param|yaml|launch|setting/.test(text) || a.topics.some((t) => /parameter_events|robot_description/.test(t.topic) && t.count > 0);
  const item = (ok: boolean, name: string, hint: string): Row => ({ status: ok ? "pass" : "warn", cells: ["check", name, ok ? "found" : hint] });
  rows.unshift(
    item(hasCalib, "Calibration", "no CameraInfo, transforms, or calibration attachment in the file"),
    item(hasCode, "Code revision", "no metadata naming a software version or git commit"),
    item(hasConfig, "Configuration", "no metadata/attachment with configuration or parameters"),
  );
  const missing = [!hasCalib && "calibration", !hasCode && "code revision", !hasConfig && "configuration"].filter(Boolean);
  out.push({
    id: "artifacts.versioned",
    category: "artifacts",
    title: "Config, calibration and code revision travel with the data",
    status: missing.length ? "warn" : "pass",
    summary: missing.length
      ? `Not found in the file: ${missing.join(", ")}. ${plural(info.metadata.length, "metadata record")}, ${plural(info.attachments.length, "attachment")}.`
      : `Calibration, code revision and configuration are all recorded (${plural(info.metadata.length, "metadata record")}, ${plural(info.attachments.length, "attachment")}).`,
    columns: ["Kind", "Name", "Content"],
    rows,
    notes: [`Recorded with "${info.library || "unknown library"}", profile "${info.profile || "none"}".`],
  });
}

function fileChecks(a: Analysis, out: Check[]): void {
  const info = a.info;
  const rows: Row[] = [];
  let status: Status = "pass";
  if (!info.indexed) {
    status = "warn";
    rows.push({ status: "warn", cells: ["Index", "The file has no summary/index (recording was probably cut off). Run `mcap recover` to fix it; random access here is limited to what fits in memory."] });
  }
  const comp = [...info.compressions.entries()].map(([k, n]) => `${k} (${n})`).join(", ");
  rows.push({ status: "info", cells: ["Chunks", `${info.chunkCount} chunks, compression: ${comp || "none"}`] });
  const undecodable = a.topics.filter((t) => t.decodeError != undefined);
  for (const t of undecodable) {
    status = worst([status, t.decodeFailures > 0 || t.count > 0 ? "warn" : "info"]);
    rows.push({ status: "warn", topic: t.topic, cells: [t.topic, `cannot decode ${t.schemaName || "(no schema)"} / ${t.messageEncoding}: ${t.decodeError}${t.decodeFailures ? ` (${t.decodeFailures} messages)` : ""}`] });
  }
  const empty = a.topics.filter((t) => t.count === 0);
  if (empty.length) {
    status = worst([status, "warn"]);
    rows.push({ status: "warn", cells: ["Empty topics", `${empty.map((t) => t.topic).join(", ")}: channel declared but no messages recorded`] });
  }
  const videos = a.topics.filter((t) => t.kind === "video");
  if (videos.length) rows.push({ status: "info", cells: ["Video", `${videos.map((t) => t.topic).join(", ")}: compressed video is checked for timing only, not decoded`] });
  out.push({
    id: "file.health",
    category: "file",
    title: "File is complete and every topic can be decoded",
    status,
    summary: `${fmt.bytes(a.size)}, ${fmt.ms(a.duration)}, ${plural(a.topics.length, "topic")}, ${a.topics.reduce((s, t) => s + t.count, 0).toLocaleString()} messages${undecodable.length ? `; ${plural(undecodable.length, "topic")} could not be decoded` : ""}.`,
    columns: ["Item", "Detail"],
    rows,
  });
}

export function runChecks(a: Analysis): Check[] {
  const out: Check[] = [];
  const guard = (name: string, fn: () => void) => {
    try {
      fn();
    } catch (err) {
      console.error(err);
      out.push({ id: `error.${name}`, category: "file", title: `Internal error in ${name} checks`, status: "warn", summary: String(err) });
    }
  };
  guard("rate", () => rateChecks(a, out));
  guard("time", () => timeChecks(a, out));
  guard("calib", () => calibChecks(a, out));
  guard("coords", () => coordChecks(a, out));
  guard("camera", () => cameraChecks(a, out));
  guard("lidar", () => lidarChecks(a, out));
  guard("run", () => runChecksFor(a, out));
  guard("artifacts", () => artifactChecks(a, out));
  guard("file", () => fileChecks(a, out));
  moreChecks(a, out, guard);
  evenMoreChecks(a, out, guard);
  return out;
}

export { Matrix4 };
