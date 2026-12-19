import type { McapSource, FileInfo } from "../mcap/reader";
import { makeDecoder, type TopicDecoder } from "../mcap/decoders";
import {
  canonicalSchema,
  frameIdOf,
  kindOf,
  stampOf,
  toCamInfo,
  toCloud,
  toGps,
  toImage,
  toImu,
  toPose,
  toTransforms,
  type Kind,
  type NCamInfo,
  type NCloud,
  type NImage,
} from "../mcap/normalize";
import { decodeImage, imageMetrics, sampleHash, type ImageMetrics } from "./image";
import { TfBuffer } from "./tf";
import { runChecks, type Check } from "./checks";

class F64 {
  a = new Float64Array(256);
  n = 0;
  push(v: number): void {
    if (this.n === this.a.length) {
      const b = new Float64Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
  done(): Float64Array {
    return this.a.slice(0, this.n);
  }
}

class F32 {
  a = new Float32Array(256);
  n = 0;
  push(v: number): void {
    if (this.n === this.a.length) {
      const b = new Float32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
  done(): Float32Array {
    return this.a.slice(0, this.n);
  }
}

export const SECTORS = 72;

const EXTRA_SCHEMAS = new Set(["sensor_msgs/JointState", "rosgraph_msgs/Log", "rcl_interfaces/Log", "diagnostic_msgs/DiagnosticArray", "foxglove.Log", "sensor_msgs/BatteryState"]);

function covState(c: any): string {
  if (c == undefined || c.length === 0) return "absent";
  if (c[0] === -1) return "unknown";
  for (let i = 0; i < c.length; i++) if (c[i] !== 0) return "set";
  return "unset";
}

function parseQos(meta: Map<string, string> | undefined): TopicInfo["qos"] {
  const raw = meta?.get("offered_qos_profiles");
  if (!raw) return undefined;
  const pick = (key: string) => new RegExp(`${key}:\\s*"?([A-Za-z_0-9]+)`).exec(raw)?.[1]?.toLowerCase();
  const name = (v: string | undefined, table: Record<string, string>) => (v == undefined ? undefined : (table[v] ?? v));
  const depth = Number(pick("depth"));
  return {
    reliability: name(pick("reliability"), { "1": "reliable", "2": "best_effort" }),
    durability: name(pick("durability"), { "1": "transient_local", "2": "volatile" }),
    depth: Number.isFinite(depth) ? depth : undefined,
  };
}

function noteLog(stats: LogStats, level: number, text: string, t: number, keep: boolean): void {
  stats.levels[level] = (stats.levels[level] ?? 0) + 1;
  if (!keep) return;
  const key = text.replace(/[-+]?\d+(\.\d+)?/g, "#").slice(0, 160);
  const e = stats.top.get(key);
  if (e) e.count++;
  else if (stats.top.size < 400) stats.top.set(key, { level, count: 1, firstAt: t });
}

export interface ImageSample extends ImageMetrics {
  t: number;
}
export interface CloudSample {
  t: number;
  total: number;
  valid: number;
  rangeP50: number;
  rangeP95: number;
  rangeMax: number;
  /** Valid returns per azimuth sector (5 degrees each, starting at -180). */
  sectors: Uint32Array;
  /** Fraction of valid returns closer than 1 m: usually the robot itself. */
  near: number;
  /** Lowest and highest intensity in the scan; NaN without an intensity field. */
  intMin: number;
  intMax: number;
}

export interface ImuStats {
  n: number;
  meanA: [number, number, number];
  meanW: [number, number, number];
  minA: [number, number, number];
  maxA: [number, number, number];
  minW: [number, number, number];
  maxW: [number, number, number];
  /** Standard deviation of |a|. */
  stdNorm: number;
  nonFinite: number;
  /** Consecutive samples with exactly the same acceleration. */
  stuck: number;
  firstStuckAt: number;
  hasOrientation: boolean;
  badOrientation: number;
  /** "unset" = all zero, "unknown" = -1 marker, "set" = filled in. */
  cov: { orientation: string; gyro: string; accel: string };
}

export interface JointStats {
  names: string[];
  min: Float64Array;
  max: Float64Array;
  /** Largest change between two consecutive messages, and when. */
  maxStep: Float64Array;
  maxStepAt: Float64Array;
  nonFinite: number;
  nameChanges: number;
  hasVelocity: boolean;
  hasEffort: boolean;
}

export interface LogStats {
  /** Messages per severity: for /rosout debug, info, warn, error, fatal; for diagnostics ok, warn, error, stale. */
  levels: number[];
  /** The most frequent warning/error texts. */
  top: Map<string, { level: number; count: number; firstAt: number }>;
}

export interface TopicInfo {
  topic: string;
  schemaName: string;
  schema: string;
  messageEncoding: string;
  kind: Kind;
  count: number;
  bytes: number;
  /** Seconds since the start of the file. */
  log: Float64Array;
  pub: Float64Array;
  /** Header stamp in seconds since the start of the file; NaN when absent. */
  stamp: Float64Array;
  hasStamp: boolean;
  frameId?: string;
  decodeError?: string;
  decodeFailures: number;
  /** Payload size of every message, bytes. */
  sizes: Float32Array;
  /** ROS 2 QoS the topic was offered with, when the recorder stored it. */
  qos?: { reliability?: string; durability?: string; depth?: number };
  joints?: JointStats;
  battery?: { n: number; first: number; last: number; min: number; minAt: number; minVoltage: number; maxVoltage: number };
  logs?: LogStats;
  diagnostics?: LogStats;
  image?: { samples: ImageSample[]; encoding: string; compressed: boolean; repeated: number; sizes: Set<string>; error?: string };
  cloud?: { samples: CloudSample[]; fields: string[]; organised?: string };
  caminfo?: { first: NCamInfo; changed: boolean };
  pose?: { frameId: string; childFrameId?: string; t: Float64Array; xyz: Float64Array; q: Float64Array; /** |twist.linear| per message; NaN without a twist. */ speed: Float64Array; covariance: string };
  gps?: { t: Float64Array; lla: Float64Array; status: Float64Array; covarianceType?: number; /** Horizontal 1-sigma from the covariance, metres; NaN when unknown. */ sigma: Float64Array };
  imu?: ImuStats;
}

export interface Analysis {
  id: number;
  name: string;
  size: number;
  source: McapSource;
  info: FileInfo;
  t0Ns: bigint;
  /** Unix time of the first message, seconds. */
  t0Sec: number;
  duration: number;
  topics: TopicInfo[];
  byTopic: Map<string, TopicInfo>;
  tf: TfBuffer;
  checks: Check[];
  scanMs: number;
}

interface Acc {
  info: TopicInfo;
  decoder?: TopicDecoder;
  log: F64;
  pub: F64;
  stamp: F64;
  nextSample: number;
  lastHash?: number;
  poseT?: F64;
  poseXyz?: F64;
  poseQ?: F64;
  gpsT?: F64;
  gpsLla?: F64;
  gpsStatus?: F64;
  imuSumA?: number[];
  imuSumW?: number[];
  sizes: F32;
  poseSpeed?: F64;
  gpsSigma?: F64;
  imuNorm?: [number, number];
  lastA?: [number, number, number];
  lastJoints?: number[];
  lastJointNames?: string;
}

function cloudStats(t: number, c: NCloud): CloudSample {
  const n = c.xyz.length / 3;
  const sectors = new Uint32Array(SECTORS);
  const stride = Math.max(1, Math.floor(n / 20000));
  const ranges: number[] = [];
  let max = 0;
  let near = 0;
  let intMin = Infinity;
  let intMax = -Infinity;
  if (c.intensity)
    for (let i = 0; i < c.intensity.length; i += stride) {
      const v = c.intensity[i]!;
      if (v < intMin) intMin = v;
      if (v > intMax) intMax = v;
    }
  for (let i = 0; i < n; i++) {
    const x = c.xyz[i * 3]!;
    const y = c.xyz[i * 3 + 1]!;
    const z = c.xyz[i * 3 + 2]!;
    const s = Math.min(SECTORS - 1, Math.floor(((Math.atan2(y, x) + Math.PI) / (2 * Math.PI)) * SECTORS));
    sectors[s]!++;
    if (i % stride === 0) {
      const r = Math.hypot(x, y, z);
      ranges.push(r);
      if (r > max) max = r;
      if (r < 1) near++;
    }
  }
  ranges.sort((a, b) => a - b);
  const q = (f: number) => (ranges.length ? ranges[Math.min(ranges.length - 1, Math.floor(f * ranges.length))]! : NaN);
  return { t, total: c.total, valid: n, rangeP50: q(0.5), rangeP95: q(0.95), rangeMax: max, sectors, near: ranges.length ? near / ranges.length : 0, intMin: c.intensity ? intMin : NaN, intMax: c.intensity ? intMax : NaN };
}

let nextId = 1;

export async function analyze(
  source: McapSource,
  onProgress: (fraction: number, label: string) => void,
): Promise<Analysis> {
  const started = performance.now();
  const tf = new TfBuffer();
  const accs = new Map<string, Acc>();
  let t0Ns = source.info.startNs;
  const knownDuration =
    source.info.startNs != undefined && source.info.endNs != undefined
      ? Number(source.info.endNs - source.info.startNs) / 1e9
      : undefined;
  const imageEvery = knownDuration != undefined ? knownDuration / 120 : 0.5;
  const cloudEvery = knownDuration != undefined ? knownDuration / 240 : 0.25;
  let t0Sec = 0;
  let t0Frac = 0;
  let lastYield = performance.now();
  let lastT = 0;

  const getAcc = (channelId: number): Acc | undefined => {
    const ch = source.channels.get(channelId);
    if (!ch) return undefined;
    let acc = accs.get(ch.topic);
    if (acc) return acc;
    const schemaName = ch.schema?.name ?? "";
    const info: TopicInfo = {
      topic: ch.topic,
      schemaName,
      schema: canonicalSchema(schemaName),
      messageEncoding: ch.messageEncoding,
      kind: kindOf(schemaName),
      count: 0,
      bytes: 0,
      log: new Float64Array(0),
      pub: new Float64Array(0),
      stamp: new Float64Array(0),
      hasStamp: false,
      decodeFailures: 0,
      sizes: new Float32Array(0),
      qos: parseQos(ch.metadata),
    };
    acc = { info, log: new F64(), pub: new F64(), stamp: new F64(), nextSample: 0, sizes: new F32() };
    try {
      acc.decoder = makeDecoder(ch.schema, ch.messageEncoding);
    } catch (err) {
      info.decodeError = (err as Error).message;
    }
    accs.set(ch.topic, acc);
    return acc;
  };

  for await (const m of source.readAll((f) => onProgress(f, "Reading messages"))) {
    const acc = getAcc(m.channelId);
    if (!acc) continue;
    if (t0Ns == undefined) t0Ns = m.logTime;
    if (t0Sec === 0 && t0Frac === 0) {
      t0Sec = Number(t0Ns / 1_000_000_000n);
      t0Frac = Number(t0Ns % 1_000_000_000n);
    }
    const info = acc.info;
    const t = Number(m.logTime - t0Ns) / 1e9;
    lastT = Math.max(lastT, t);
    acc.log.push(t);
    acc.pub.push(Number(m.publishTime - t0Ns) / 1e9);
    info.count++;
    info.bytes += m.data.byteLength;
    acc.sizes.push(m.data.byteLength);

    const kind = info.kind;
    const sampled = (kind === "image" || kind === "cloud") && t >= acc.nextSample;
    const needFull = sampled || kind === "tf" || kind === "caminfo" || kind === "pose" || kind === "gps" || kind === "imu" || EXTRA_SCHEMAS.has(info.schema);
    let stamp: [number, number] | undefined;
    let msg: any;
    if (acc.decoder) {
      try {
        if (acc.decoder.fastStamp && !needFull) stamp = acc.decoder.fastStamp(m.data);
        else {
          msg = acc.decoder.decode(m.data);
          stamp = stampOf(msg);
        }
      } catch (err) {
        info.decodeFailures++;
        info.decodeError ??= (err as Error).message;
      }
    }
    const stampRel = stamp ? stamp[0] - t0Sec + (stamp[1] - t0Frac) / 1e9 : NaN;
    if (stamp) info.hasStamp = true;
    acc.stamp.push(stampRel);

    if (kind === "image") {
      info.image ??= { samples: [], encoding: "", compressed: false, repeated: 0, sizes: new Set() };
      let img: NImage | undefined;
      let hash: number;
      if (msg != undefined) {
        img = toImage(msg);
        hash = sampleHash(img.data);
      } else {
        hash = sampleHash(m.data, Math.min(64, m.data.length));
      }
      // The hash covers different bytes on the two paths, so only compare like with like.
      const tagged = hash * 2 + (msg != undefined && acc.decoder?.fastStamp ? 1 : 0);
      if (acc.lastHash === tagged) info.image.repeated++;
      acc.lastHash = tagged;
      if (img && sampled) {
        acc.nextSample = t + imageEvery;
        acc.lastHash = undefined;
        info.frameId ??= img.frameId;
        info.image.encoding = img.encoding;
        info.image.compressed = img.compressed;
        try {
          const bmp = await decodeImage(img);
          const metrics = imageMetrics(bmp);
          bmp.close();
          info.image.sizes.add(`${metrics.width}x${metrics.height}`);
          info.image.samples.push({ t, ...metrics });
        } catch (err) {
          info.image.error ??= (err as Error).message;
        }
      }
    } else if (kind === "cloud" && msg != undefined) {
      acc.nextSample = t + cloudEvery;
      info.cloud ??= { samples: [], fields: [] };
      try {
        const c = toCloud(msg, info.schema);
        if (info.cloud.fields.length === 0 && msg.points?.[0]?.offset_time != undefined) info.cloud.fields = ["x", "y", "z", "reflectivity", "offset_time"];
        if (info.cloud.fields.length === 0 && Array.isArray(msg.fields)) {
          info.cloud.fields = msg.fields.map((f: any) => String(f.name));
          if (msg.height != undefined && msg.width != undefined) info.cloud.organised = `${msg.height}×${msg.width}${msg.is_dense === false ? ", not dense" : ""}`;
        }
        info.frameId ??= c.frameId;
        info.cloud.samples.push(cloudStats(t, c));
      } catch (err) {
        info.decodeError ??= (err as Error).message;
      }
    } else if (msg != undefined) {
      if (kind === "tf") {
        const isStatic = info.topic.includes("static");
        for (const tr of toTransforms(msg)) {
          const ts = tr.stamp ? tr.stamp[0] - t0Sec + (tr.stamp[1] - t0Frac) / 1e9 : t;
          tf.add(tr.parent, tr.child, Number.isFinite(ts) && Math.abs(ts - t) < 3600 ? ts : t, tr.t, tr.q, isStatic);
        }
      } else if (kind === "caminfo") {
        const ci = toCamInfo(msg);
        info.frameId ??= ci.frameId;
        if (!info.caminfo) info.caminfo = { first: ci, changed: false };
        else if (!info.caminfo.changed) {
          const a = info.caminfo.first;
          const same = (x: number[], y: number[]) => x.length === y.length && x.every((v, i) => v === y[i]);
          if (!same(a.K, ci.K) || !same(a.D, ci.D) || !same(a.P, ci.P) || a.width !== ci.width) info.caminfo.changed = true;
        }
      } else if (kind === "pose") {
        const p = toPose(msg);
        if (p) {
          info.frameId ??= p.frameId;
          acc.poseT ??= new F64();
          acc.poseXyz ??= new F64();
          acc.poseQ ??= new F64();
          info.pose ??= {
            frameId: p.frameId,
            childFrameId: p.childFrameId,
            t: new Float64Array(0),
            xyz: new Float64Array(0),
            q: new Float64Array(0),
            speed: new Float64Array(0),
            covariance: covState(msg.pose?.covariance),
          };
          acc.poseSpeed ??= new F64();
          const lin = msg.twist?.twist?.linear;
          acc.poseSpeed.push(lin ? Math.hypot(Number(lin.x), Number(lin.y), Number(lin.z)) : NaN);
          acc.poseT.push(t);
          for (const v of p.p) acc.poseXyz.push(v);
          for (const v of p.q) acc.poseQ.push(v);
        }
      } else if (kind === "gps") {
        const g = toGps(msg);
        info.frameId ??= frameIdOf(msg);
        acc.gpsT ??= new F64();
        acc.gpsLla ??= new F64();
        acc.gpsStatus ??= new F64();
        acc.gpsT.push(t);
        acc.gpsLla.push(g.lat);
        acc.gpsLla.push(g.lon);
        acc.gpsLla.push(g.alt);
        acc.gpsStatus.push(g.status ?? NaN);
        acc.gpsSigma ??= new F64();
        const pc = msg.position_covariance;
        const ctype = msg.position_covariance_type;
        acc.gpsSigma.push(pc && pc.length >= 5 && ctype !== 0 && pc[0] > 0 ? Math.sqrt((Number(pc[0]) + Number(pc[4])) / 2) : NaN);
        if (ctype != undefined) (info as any)._ctype = Number(ctype);
      } else if (kind === "imu") {
        const u = toImu(msg);
        info.frameId ??= frameIdOf(msg);
        acc.imuSumA ??= [0, 0, 0];
        acc.imuSumW ??= [0, 0, 0];
        const q = msg.orientation;
        const im = (info.imu ??= {
          n: 0,
          meanA: [0, 0, 0],
          meanW: [0, 0, 0],
          minA: [Infinity, Infinity, Infinity],
          maxA: [-Infinity, -Infinity, -Infinity],
          minW: [Infinity, Infinity, Infinity],
          maxW: [-Infinity, -Infinity, -Infinity],
          stdNorm: NaN,
          nonFinite: 0,
          stuck: 0,
          firstStuckAt: NaN,
          hasOrientation: false,
          badOrientation: 0,
          cov: { orientation: covState(msg.orientation_covariance), gyro: covState(msg.angular_velocity_covariance), accel: covState(msg.linear_acceleration_covariance) },
        });
        const finite = u.a.every(Number.isFinite) && u.w.every(Number.isFinite);
        if (!finite) im.nonFinite++;
        else {
          for (let i = 0; i < 3; i++) {
            acc.imuSumA[i]! += u.a[i]!;
            acc.imuSumW[i]! += u.w[i]!;
            if (u.a[i]! < im.minA[i]!) im.minA[i] = u.a[i]!;
            if (u.a[i]! > im.maxA[i]!) im.maxA[i] = u.a[i]!;
            if (u.w[i]! < im.minW[i]!) im.minW[i] = u.w[i]!;
            if (u.w[i]! > im.maxW[i]!) im.maxW[i] = u.w[i]!;
          }
          const norm = Math.hypot(u.a[0], u.a[1], u.a[2]);
          acc.imuNorm ??= [0, 0];
          acc.imuNorm[0] += norm;
          acc.imuNorm[1] += norm * norm;
          const l = acc.lastA;
          if (l && l[0] === u.a[0] && l[1] === u.a[1] && l[2] === u.a[2]) {
            if (im.stuck === 0) im.firstStuckAt = t;
            im.stuck++;
          }
          acc.lastA = u.a;
          im.n++;
        }
        if (q) {
          const qn = Math.hypot(Number(q.x), Number(q.y), Number(q.z), Number(q.w));
          if (qn > 1e-6) {
            im.hasOrientation = true;
            if (Math.abs(qn - 1) > 1e-2) im.badOrientation++;
          }
        }
      } else if (info.schema === "sensor_msgs/JointState") {
        const pos = Array.from((msg.position ?? []) as ArrayLike<number>, Number);
        const names: string[] = Array.from(msg.name ?? [], String);
        const key = names.join("|");
        const js = (info.joints ??= {
          names,
          min: new Float64Array(pos.length).fill(Infinity),
          max: new Float64Array(pos.length).fill(-Infinity),
          maxStep: new Float64Array(pos.length),
          maxStepAt: new Float64Array(pos.length).fill(NaN),
          nonFinite: 0,
          nameChanges: 0,
          hasVelocity: false,
          hasEffort: false,
        });
        if (msg.velocity?.length) js.hasVelocity = true;
        if (msg.effort?.length) js.hasEffort = true;
        if (acc.lastJointNames != undefined && acc.lastJointNames !== key) js.nameChanges++;
        else if (pos.length === js.min.length) {
          for (let i = 0; i < pos.length; i++) {
            const v = pos[i]!;
            if (!Number.isFinite(v)) {
              js.nonFinite++;
              continue;
            }
            if (v < js.min[i]!) js.min[i] = v;
            if (v > js.max[i]!) js.max[i] = v;
            const prev = acc.lastJoints?.[i];
            if (prev != undefined && Number.isFinite(prev)) {
              const d = Math.abs(v - prev);
              if (d > js.maxStep[i]!) {
                js.maxStep[i] = d;
                js.maxStepAt[i] = t;
              }
            }
          }
          acc.lastJoints = pos;
        }
        acc.lastJointNames = key;
      } else if (info.schema === "sensor_msgs/BatteryState") {
        const pct = Number(msg.percentage);
        const v = Number(msg.voltage);
        const bt = (info.battery ??= { n: 0, first: pct, last: pct, min: Infinity, minAt: NaN, minVoltage: Infinity, maxVoltage: -Infinity });
        bt.n++;
        bt.last = pct;
        if (pct < bt.min) {
          bt.min = pct;
          bt.minAt = t;
        }
        if (Number.isFinite(v)) {
          if (v < bt.minVoltage) bt.minVoltage = v;
          if (v > bt.maxVoltage) bt.maxVoltage = v;
        }
      } else if (info.schema === "diagnostic_msgs/DiagnosticArray") {
        const d = (info.diagnostics ??= { levels: [0, 0, 0, 0], top: new Map() });
        for (const st of msg.status ?? []) {
          const level = Number(st.level) & 3;
          noteLog(d, level, `${st.name}: ${st.message}`, t, level > 0);
        }
      } else if (EXTRA_SCHEMAS.has(info.schema)) {
        // rosgraph_msgs/Log uses 1,2,4,8,16; rcl_interfaces/Log 10..50; foxglove.Log 1..5.
        const raw = Number(msg.level);
        const level = info.schema === "rosgraph_msgs/Log" ? Math.max(0, Math.round(Math.log2(Math.max(1, raw)))) : info.schema === "rcl_interfaces/Log" ? Math.max(0, Math.round(raw / 10) - 1) : Math.max(0, raw - 1);
        const l = (info.logs ??= { levels: [0, 0, 0, 0, 0], top: new Map() });
        noteLog(l, Math.min(4, level), `[${msg.name ?? ""}] ${msg.msg ?? msg.message ?? ""}`, t, level >= 2);
      } else {
        info.frameId ??= frameIdOf(msg);
      }
    }

    if (performance.now() - lastYield > 40) {
      await new Promise((r) => setTimeout(r));
      lastYield = performance.now();
    }
  }

  onProgress(1, "Running checks");
  const topics: TopicInfo[] = [];
  for (const acc of accs.values()) {
    const info = acc.info;
    info.log = acc.log.done();
    info.pub = acc.pub.done();
    info.stamp = acc.stamp.done();
    info.sizes = acc.sizes.done();
    if (info.pose && acc.poseT) {
      info.pose.t = acc.poseT.done();
      info.pose.xyz = acc.poseXyz!.done();
      info.pose.q = acc.poseQ!.done();
      info.pose.speed = acc.poseSpeed!.done();
    }
    if (acc.gpsT) info.gps = { t: acc.gpsT.done(), lla: acc.gpsLla!.done(), status: acc.gpsStatus!.done(), covarianceType: (info as any)._ctype, sigma: acc.gpsSigma!.done() };
    if (info.imu && acc.imuSumA) {
      info.imu.meanA = acc.imuSumA.map((v) => v / info.imu!.n) as [number, number, number];
      info.imu.meanW = acc.imuSumW!.map((v) => v / info.imu!.n) as [number, number, number];
      if (acc.imuNorm && info.imu.n > 1) info.imu.stdNorm = Math.sqrt(Math.max(0, acc.imuNorm[1] / info.imu.n - (acc.imuNorm[0] / info.imu.n) ** 2));
    }
    topics.push(info);
  }
  // Channels that never produced a message are still worth listing.
  for (const ch of source.channels.values()) {
    if (!accs.has(ch.topic)) {
      const a = getAcc(ch.id);
      if (a) topics.push(a.info);
    }
  }
  topics.sort((a, b) => a.topic.localeCompare(b.topic));

  const analysis: Analysis = {
    id: nextId++,
    name: source.name,
    size: source.file.size,
    source,
    info: source.info,
    t0Ns: t0Ns ?? 0n,
    t0Sec: t0Sec + t0Frac / 1e9,
    duration: knownDuration ?? lastT,
    topics,
    byTopic: new Map(topics.map((t) => [t.topic, t])),
    tf,
    checks: [],
    scanMs: 0,
  };
  analysis.checks = runChecks(analysis);
  analysis.scanMs = performance.now() - started;
  return analysis;
}

/** Index of the message on `info` whose log time is closest to (or last before) t. */
export function indexAt(times: Float64Array, t: number, mode: "nearest" | "latest" = "nearest"): number {
  const n = times.length;
  if (n === 0) return -1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid]! <= t) lo = mid;
    else hi = mid - 1;
  }
  if (mode === "nearest" && lo + 1 < n && Math.abs(times[lo + 1]! - t) < Math.abs(times[lo]! - t)) return lo + 1;
  return lo;
}

const cache = new Map<string, Promise<any>>();

/** Decode message number `index` of a topic (random access into the file). */
export function loadMessage(a: Analysis, topic: string, index: number): Promise<any> {
  const key = `${a.id}\n${topic}\n${index}`;
  let p = cache.get(key);
  if (p) {
    cache.delete(key);
    cache.set(key, p);
    return p;
  }
  p = (async () => {
    const info = a.byTopic.get(topic);
    if (!info || index < 0 || index >= info.count) return undefined;
    const ns = a.t0Ns + BigInt(Math.round(info.log[index]! * 1e9));
    const msgs = await a.source.readRange(topic, ns - 2000n, ns + 2000n);
    if (msgs.length === 0) return undefined;
    let best = msgs[0]!;
    for (const m of msgs) if (absBig(m.logTime - ns) < absBig(best.logTime - ns)) best = m;
    const ch = a.source.channels.get(best.channelId)!;
    return makeDecoderCached(a, ch.id).decode(best.data);
  })();
  cache.set(key, p);
  if (cache.size > 48) cache.delete(cache.keys().next().value!);
  return p;
}

function absBig(x: bigint): bigint {
  return x < 0n ? -x : x;
}

const decoders = new Map<string, TopicDecoder>();
function makeDecoderCached(a: Analysis, channelId: number): TopicDecoder {
  const key = `${a.id}/${channelId}`;
  let d = decoders.get(key);
  if (!d) {
    const ch = a.source.channels.get(channelId)!;
    decoders.set(key, (d = makeDecoder(ch.schema, ch.messageEncoding)));
  }
  return d;
}
