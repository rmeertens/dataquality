export type Kind = "image" | "video" | "cloud" | "caminfo" | "tf" | "pose" | "gps" | "imu" | "other";

export function canonicalSchema(name: string): string {
  let n = name.replace("/msg/", "/");
  if (n.startsWith("foxglove_msgs/")) n = "foxglove." + n.slice("foxglove_msgs/".length);
  return n;
}

const KINDS: Record<string, Kind> = {
  "sensor_msgs/Image": "image",
  "sensor_msgs/CompressedImage": "image",
  "foxglove.RawImage": "image",
  "foxglove.CompressedImage": "image",
  "foxglove.CompressedVideo": "video",
  "sensor_msgs/PointCloud2": "cloud",
  "sensor_msgs/LaserScan": "cloud",
  "foxglove.PointCloud": "cloud",
  "foxglove.LaserScan": "cloud",
  "livox_ros_driver2/CustomMsg": "cloud",
  "livox_ros_driver/CustomMsg": "cloud",
  "sensor_msgs/CameraInfo": "caminfo",
  "foxglove.CameraCalibration": "caminfo",
  "tf2_msgs/TFMessage": "tf",
  "tf/tfMessage": "tf",
  "foxglove.FrameTransform": "tf",
  "foxglove.FrameTransforms": "tf",
  "nav_msgs/Odometry": "pose",
  "geometry_msgs/PoseStamped": "pose",
  "geometry_msgs/PoseWithCovarianceStamped": "pose",
  "foxglove.PoseInFrame": "pose",
  "sensor_msgs/NavSatFix": "gps",
  "foxglove.LocationFix": "gps",
  "sensor_msgs/Imu": "imu",
};

export function kindOf(schemaName: string): Kind {
  return KINDS[canonicalSchema(schemaName)] ?? "other";
}

export type Stamp = [sec: number, nsec: number];

function toStamp(s: any): Stamp | undefined {
  if (s == undefined || typeof s !== "object") return undefined;
  const sec = s.sec ?? s.seconds;
  const nsec = s.nsec ?? s.nanosec ?? s.nanos ?? 0;
  if (sec == undefined) return undefined;
  return [Number(sec), Number(nsec)];
}

export function stampOf(msg: any): Stamp | undefined {
  if (msg == undefined) return undefined;
  if (msg.header?.stamp != undefined) return toStamp(msg.header.stamp);
  if (msg.timestamp != undefined) return toStamp(msg.timestamp);
  if (Array.isArray(msg.transforms) && msg.transforms.length > 0) return stampOf(msg.transforms[0]);
  return undefined;
}

export function frameIdOf(msg: any): string | undefined {
  const f = msg?.header?.frame_id ?? msg?.frame_id;
  return typeof f === "string" ? cleanFrame(f) : undefined;
}

export function cleanFrame(f: string): string {
  return f.startsWith("/") ? f.slice(1) : f;
}

function bytesOf(data: any): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (typeof data === "string") {
    const bin = atob(data);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return Uint8Array.from(data ?? []);
}

export interface NImage {
  frameId: string;
  compressed: boolean;
  /** Raw pixel encoding (rgb8, mono8, ...) or compressed format (jpeg, png, ...). */
  encoding: string;
  width?: number;
  height?: number;
  step?: number;
  bigEndian?: boolean;
  data: Uint8Array;
}

export function toImage(msg: any): NImage {
  const frameId = frameIdOf(msg) ?? "";
  if (msg.format != undefined && msg.width == undefined) {
    return { frameId, compressed: true, encoding: String(msg.format), data: bytesOf(msg.data) };
  }
  return {
    frameId,
    compressed: false,
    encoding: String(msg.encoding),
    width: msg.width,
    height: msg.height,
    step: msg.step,
    bigEndian: Boolean(msg.is_bigendian),
    data: bytesOf(msg.data),
  };
}

export interface NCamInfo {
  frameId: string;
  width: number;
  height: number;
  model: string;
  D: number[];
  K: number[];
  R: number[];
  P: number[];
}

export function toCamInfo(msg: any): NCamInfo {
  const arr = (a: any) => Array.from((a ?? []) as ArrayLike<number>, Number);
  return {
    frameId: frameIdOf(msg) ?? "",
    width: msg.width,
    height: msg.height,
    model: msg.distortion_model ?? "",
    D: arr(msg.D ?? msg.d),
    K: arr(msg.K ?? msg.k),
    R: arr(msg.R ?? msg.r),
    P: arr(msg.P ?? msg.p),
  };
}

export interface NTransform {
  parent: string;
  child: string;
  stamp?: Stamp;
  t: [number, number, number];
  q: [number, number, number, number];
}

function v3(v: any): [number, number, number] {
  return [Number(v?.x ?? 0), Number(v?.y ?? 0), Number(v?.z ?? 0)];
}
function q4(q: any): [number, number, number, number] {
  return [Number(q?.x ?? 0), Number(q?.y ?? 0), Number(q?.z ?? 0), Number(q?.w ?? 1)];
}

export function toTransforms(msg: any): NTransform[] {
  const list: any[] = Array.isArray(msg.transforms) ? msg.transforms : [msg];
  return list.map((m) => {
    if (m.transform != undefined) {
      return {
        parent: cleanFrame(m.header?.frame_id ?? ""),
        child: cleanFrame(m.child_frame_id ?? ""),
        stamp: stampOf(m),
        t: v3(m.transform.translation),
        q: q4(m.transform.rotation),
      };
    }
    return {
      parent: cleanFrame(m.parent_frame_id ?? ""),
      child: cleanFrame(m.child_frame_id ?? ""),
      stamp: stampOf(m),
      t: v3(m.translation),
      q: q4(m.rotation),
    };
  });
}

export interface NPose {
  frameId: string;
  childFrameId?: string;
  p: [number, number, number];
  q: [number, number, number, number];
}

export function toPose(msg: any): NPose | undefined {
  let pose = msg.pose;
  if (pose?.pose != undefined) pose = pose.pose;
  if (pose?.position == undefined) return undefined;
  return {
    frameId: frameIdOf(msg) ?? "",
    childFrameId: typeof msg.child_frame_id === "string" ? cleanFrame(msg.child_frame_id) : undefined,
    p: v3(pose.position),
    q: q4(pose.orientation),
  };
}

export interface NGps {
  lat: number;
  lon: number;
  alt: number;
  status?: number;
}

export function toGps(msg: any): NGps {
  return {
    lat: Number(msg.latitude),
    lon: Number(msg.longitude),
    alt: Number(msg.altitude),
    status: msg.status?.status,
  };
}

export interface NImu {
  a: [number, number, number];
  w: [number, number, number];
}

export function toImu(msg: any): NImu {
  return { a: v3(msg.linear_acceleration), w: v3(msg.angular_velocity) };
}

export interface NCloud {
  frameId: string;
  /** Points in the message, including invalid ones. */
  total: number;
  /** Finite, non-origin points: xyz triples. */
  xyz: Float32Array;
  intensity?: Float32Array;
}

type FieldReader = (view: DataView, offset: number, little: boolean) => number;
const READERS: Record<string, FieldReader> = {
  i8: (v, o) => v.getInt8(o),
  u8: (v, o) => v.getUint8(o),
  i16: (v, o, l) => v.getInt16(o, l),
  u16: (v, o, l) => v.getUint16(o, l),
  i32: (v, o, l) => v.getInt32(o, l),
  u32: (v, o, l) => v.getUint32(o, l),
  f32: (v, o, l) => v.getFloat32(o, l),
  f64: (v, o, l) => v.getFloat64(o, l),
};
const ROS_TYPES = ["", "i8", "u8", "i16", "u16", "i32", "u32", "f32", "f64"];
const FOX_TYPES = ["", "u8", "i8", "u16", "i16", "u32", "i32", "f32", "f64"];

export function toCloud(msg: any, schema: string): NCloud {
  const frameId = frameIdOf(msg) ?? "";
  if (schema.endsWith("/CustomMsg")) {
    const pts = (msg.points ?? []) as any[];
    const xyz = new Float32Array(pts.length * 3);
    const inten = new Float32Array(pts.length);
    for (let i = 0; i < pts.length; i++) {
      xyz[i * 3] = pts[i].x;
      xyz[i * 3 + 1] = pts[i].y;
      xyz[i * 3 + 2] = pts[i].z;
      inten[i] = pts[i].reflectivity;
    }
    return { frameId, total: pts.length, xyz, intensity: inten };
  }
  if (schema === "foxglove.LaserScan") {
    const ranges = msg.ranges as ArrayLike<number>;
    const n = ranges.length;
    const xyz = new Float32Array(n * 3);
    const inten = msg.intensities?.length === n ? new Float32Array(n) : undefined;
    const step = n > 1 ? (msg.end_angle - msg.start_angle) / (n - 1) : 0;
    let k = 0;
    for (let i = 0; i < n; i++) {
      const r = ranges[i]!;
      if (!Number.isFinite(r) || r <= 0) continue;
      const a = msg.start_angle + i * step;
      xyz[k * 3] = r * Math.cos(a);
      xyz[k * 3 + 1] = r * Math.sin(a);
      if (inten) inten[k] = msg.intensities[i];
      k++;
    }
    return { frameId, total: n, xyz: xyz.subarray(0, k * 3), intensity: inten?.subarray(0, k) };
  }
  if (schema === "sensor_msgs/LaserScan") {
    const ranges = msg.ranges as ArrayLike<number>;
    const n = ranges.length;
    const xyz = new Float32Array(n * 3);
    const inten = msg.intensities?.length === n ? new Float32Array(n) : undefined;
    let k = 0;
    for (let i = 0; i < n; i++) {
      const r = ranges[i]!;
      if (!Number.isFinite(r) || r <= 0 || r < msg.range_min || r > msg.range_max) continue;
      const a = msg.angle_min + i * msg.angle_increment;
      xyz[k * 3] = r * Math.cos(a);
      xyz[k * 3 + 1] = r * Math.sin(a);
      if (inten) inten[k] = msg.intensities[i];
      k++;
    }
    return { frameId, total: n, xyz: xyz.subarray(0, k * 3), intensity: inten?.subarray(0, k) };
  }
  const isFox = msg.point_stride != undefined;
  const stride: number = isFox ? msg.point_stride : msg.point_step;
  const data = bytesOf(msg.data);
  const little = isFox ? true : !msg.is_bigendian;
  const types = isFox ? FOX_TYPES : ROS_TYPES;
  const field = (name: string) => {
    const f = (msg.fields as any[]).find((x) => x.name === name);
    if (!f) return undefined;
    const type = types[isFox ? f.type : f.datatype];
    return type ? { offset: f.offset as number, type, read: READERS[type]! } : undefined;
  };
  const fx = field("x");
  const fy = field("y");
  const fz = field("z");
  const fi = field("intensity") ?? field("i") ?? field("reflectivity");
  if (!fx || !fy || !fz || !(stride > 0)) return { frameId, total: 0, xyz: new Float32Array(0) };
  const n = Math.floor(data.byteLength / stride);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const xyz = new Float32Array(n * 3);
  const inten = fi ? new Float32Array(n) : undefined;
  let k = 0;
  for (let i = 0; i < n; i++) {
    const o = i * stride;
    const x = fx.read(view, o + fx.offset, little);
    const y = fy.read(view, o + fy.offset, little);
    const z = fz.read(view, o + fz.offset, little);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if (x === 0 && y === 0 && z === 0) continue;
    xyz[k * 3] = x;
    xyz[k * 3 + 1] = y;
    xyz[k * 3 + 2] = z;
    if (inten) inten[k] = fi!.read(view, o + fi!.offset, little);
    k++;
  }
  return { frameId, total: n, xyz: xyz.subarray(0, k * 3), intensity: inten?.subarray(0, k) };
}
