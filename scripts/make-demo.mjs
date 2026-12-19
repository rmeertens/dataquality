// Generates public/demo.mcap: a synthetic ROS 2 recording of a car driving a circle,
// with deliberate data-quality defects so every check has something to show.
import { McapWriter } from "@mcap/core";
import { parse } from "@foxglove/rosmsg";
import { MessageWriter } from "@foxglove/rosmsg2-serialization";
import jpeg from "jpeg-js";
import { zstdCompressSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const SEP = "\n================================================================================\n";
const HEADER = `MSG: std_msgs/Header\nbuiltin_interfaces/Time stamp\nstring frame_id${SEP}MSG: builtin_interfaces/Time\nint32 sec\nuint32 nanosec`;
const GEOM = [
  "MSG: geometry_msgs/Vector3\nfloat64 x\nfloat64 y\nfloat64 z",
  "MSG: geometry_msgs/Quaternion\nfloat64 x\nfloat64 y\nfloat64 z\nfloat64 w",
  "MSG: geometry_msgs/Point\nfloat64 x\nfloat64 y\nfloat64 z",
  "MSG: geometry_msgs/Pose\ngeometry_msgs/Point position\ngeometry_msgs/Quaternion orientation",
].join(SEP);
const SCHEMAS = {
  "sensor_msgs/msg/CompressedImage": `std_msgs/Header header\nstring format\nuint8[] data${SEP}${HEADER}`,
  "sensor_msgs/msg/CameraInfo": `std_msgs/Header header\nuint32 height\nuint32 width\nstring distortion_model\nfloat64[] d\nfloat64[9] k\nfloat64[9] r\nfloat64[12] p\nuint32 binning_x\nuint32 binning_y\nsensor_msgs/RegionOfInterest roi${SEP}MSG: sensor_msgs/RegionOfInterest\nuint32 x_offset\nuint32 y_offset\nuint32 height\nuint32 width\nbool do_rectify${SEP}${HEADER}`,
  "sensor_msgs/msg/PointCloud2": `std_msgs/Header header\nuint32 height\nuint32 width\nsensor_msgs/PointField[] fields\nbool is_bigendian\nuint32 point_step\nuint32 row_step\nuint8[] data\nbool is_dense${SEP}MSG: sensor_msgs/PointField\nstring name\nuint32 offset\nuint8 datatype\nuint32 count${SEP}${HEADER}`,
  "tf2_msgs/msg/TFMessage": `geometry_msgs/TransformStamped[] transforms${SEP}MSG: geometry_msgs/TransformStamped\nstd_msgs/Header header\nstring child_frame_id\ngeometry_msgs/Transform transform${SEP}MSG: geometry_msgs/Transform\ngeometry_msgs/Vector3 translation\ngeometry_msgs/Quaternion rotation${SEP}${GEOM}${SEP}${HEADER}`,
  "nav_msgs/msg/Odometry": `std_msgs/Header header\nstring child_frame_id\ngeometry_msgs/PoseWithCovariance pose\ngeometry_msgs/TwistWithCovariance twist${SEP}MSG: geometry_msgs/PoseWithCovariance\ngeometry_msgs/Pose pose\nfloat64[36] covariance${SEP}MSG: geometry_msgs/TwistWithCovariance\ngeometry_msgs/Twist twist\nfloat64[36] covariance${SEP}MSG: geometry_msgs/Twist\ngeometry_msgs/Vector3 linear\ngeometry_msgs/Vector3 angular${SEP}${GEOM}${SEP}${HEADER}`,
  "geometry_msgs/msg/PoseStamped": `std_msgs/Header header\ngeometry_msgs/Pose pose${SEP}${GEOM}${SEP}${HEADER}`,
  "sensor_msgs/msg/Imu": `std_msgs/Header header\ngeometry_msgs/Quaternion orientation\nfloat64[9] orientation_covariance\ngeometry_msgs/Vector3 angular_velocity\nfloat64[9] angular_velocity_covariance\ngeometry_msgs/Vector3 linear_acceleration\nfloat64[9] linear_acceleration_covariance${SEP}${GEOM}${SEP}${HEADER}`,
  "sensor_msgs/msg/NavSatFix": `std_msgs/Header header\nsensor_msgs/NavSatStatus status\nfloat64 latitude\nfloat64 longitude\nfloat64 altitude\nfloat64[9] position_covariance\nuint8 position_covariance_type${SEP}MSG: sensor_msgs/NavSatStatus\nint8 status\nuint16 service${SEP}${HEADER}`,
};

// ---------- small maths ----------
let seed = 12345;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qaxis = (axis, ang) => {
  const s = Math.sin(ang / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(ang / 2)];
};
const qrot = (q, v) => {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
};
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
// base_link (x forward, y left, z up) -> optical (z forward, x right, y down)
const OPTICAL = qmul(qaxis([0, 0, 1], -Math.PI / 2), qaxis([1, 0, 0], -Math.PI / 2));

// ---------- world ----------
const R = 20; // radius of the driven circle
const SPEED = 5;
const OMEGA = SPEED / R;
const boxes = [];
for (let i = 0; i < 14; i++) {
  const ang = (i / 14) * 2 * Math.PI + 0.2;
  const rad = i % 2 === 0 ? R + 5 + (i % 3) : R - 6 - (i % 3);
  const w = 0.8 + (i % 3) * 0.7;
  const h = 1 + (i % 4) * 0.9;
  const cx = rad * Math.cos(ang);
  const cy = rad * Math.sin(ang);
  boxes.push({ min: [cx - w, cy - w, 0], max: [cx + w, cy + w, h], color: [[200, 70, 60], [60, 120, 200], [230, 180, 50], [80, 170, 90]][i % 4] });
}
// A long wall outside the circle: good for judging lidar-to-lidar alignment.
boxes.push({ min: [-34, -34, 0], max: [34, -32, 3], color: [150, 150, 160] });
boxes.push({ min: [32, -34, 0], max: [34, 34, 3], color: [160, 150, 150] });

function pose(t) {
  const a = OMEGA * t;
  return { p: [R * Math.cos(a), R * Math.sin(a), 0], yaw: a + Math.PI / 2 };
}

/** Returns { d, color, n } of the first hit, or undefined for sky. */
function cast(o, dir, maxD) {
  let best = maxD;
  let hit;
  if (dir[2] < -1e-6) {
    const d = -o[2] / dir[2];
    if (d < best) {
      best = d;
      hit = { ground: true };
    }
  }
  for (const b of boxes) {
    let t0 = 0;
    let t1 = best;
    let axis = -1;
    let ok = true;
    for (let k = 0; k < 3; k++) {
      const inv = 1 / dir[k];
      let a = (b.min[k] - o[k]) * inv;
      let c = (b.max[k] - o[k]) * inv;
      if (a > c) [a, c] = [c, a];
      if (a > t0) {
        t0 = a;
        axis = k;
      }
      if (c < t1) t1 = c;
      if (t0 > t1) {
        ok = false;
        break;
      }
    }
    if (ok && axis >= 0 && t0 < best) {
      best = t0;
      hit = { box: b, axis };
    }
  }
  if (!hit) return undefined;
  const p = [o[0] + dir[0] * best, o[1] + dir[1] * best, o[2] + dir[2] * best];
  let color;
  if (hit.ground) {
    const r = Math.hypot(p[0], p[1]);
    const ang = Math.atan2(p[1], p[0]);
    const check = (Math.floor(p[0] / 2) + Math.floor(p[1] / 2)) & 1;
    let g = check ? 95 : 120;
    color = [g, g, g + 5];
    const dash = Math.floor((ang * R) / 2) & 1;
    if (Math.abs(r - R) < 0.1 && dash) color = [240, 220, 60];
    if (Math.abs(r - (R - 2.5)) < 0.12 || Math.abs(r - (R + 2.5)) < 0.12) color = [245, 245, 245];
  } else {
    const shade = [0.75, 0.9, 1.1][hit.axis];
    const u = hit.axis === 2 ? p[0] : p[2];
    const v = hit.axis === 0 ? p[1] : p[0];
    const stripe = (Math.floor(u * 2) + Math.floor(v * 2)) & 1 ? 1 : 0.8;
    color = hit.box.color.map((c) => c * shade * stripe);
  }
  return { d: best, color, intensity: hit.ground ? 0.2 : 0.8 };
}

// ---------- sensors ----------
const W = 320;
const H = 200;
const FX = 230;
const cams = [
  { name: "front", yaw: 0, pos: [1.6, 0, 1.4] },
  { name: "front_left", yaw: (55 * Math.PI) / 180, pos: [1.4, 0.5, 1.4] },
  { name: "front_right", yaw: (-55 * Math.PI) / 180, pos: [1.4, -0.5, 1.4] },
].map((c) => ({
  ...c,
  frame: `camera_${c.name}_optical`,
  q: qmul(qmul(qaxis([0, 0, 1], c.yaw), qaxis([0, 1, 0], (8 * Math.PI) / 180)), OPTICAL),
}));
const lidars = [
  { name: "top", frame: "lidar_top", pos: [0.8, 0, 1.9], yaw: 0, trueYaw: 0, rings: 12, az: 240, elev: [-22, 4] },
  // The rear lidar's stored extrinsics are 3 degrees off from where it really is.
  { name: "rear", frame: "lidar_rear", pos: [-1.2, 0, 1.0], yaw: Math.PI, trueYaw: Math.PI + (3 * Math.PI) / 180, rings: 6, az: 120, elev: [-10, 5] },
];

function render(cam, t, blur) {
  const { p, yaw } = pose(t);
  const qb = qaxis([0, 0, 1], yaw);
  const o = add(p, qrot(qb, cam.pos));
  const q = qmul(qb, cam.q);
  const rgba = Buffer.alloc(W * H * 4);
  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const dc = [(u + 0.5 - W / 2) / FX, (v + 0.5 - H / 2) / FX, 1];
      const n = Math.hypot(dc[0], dc[1], 1);
      const dir = qrot(q, [dc[0] / n, dc[1] / n, dc[2] / n]);
      const hit = cast(o, dir, 300);
      let c;
      if (hit) {
        const fog = Math.min(1, hit.d / 150);
        c = hit.color.map((x) => x * (1 - fog) + 190 * fog);
      } else {
        const k = Math.max(0, Math.min(1, dir[2] * 2.5));
        c = [185 - 80 * k, 205 - 60 * k, 235 - 20 * k];
      }
      const i = (v * W + u) * 4;
      const noise = gauss() * 3;
      rgba[i] = Math.max(0, Math.min(255, c[0] + noise));
      rgba[i + 1] = Math.max(0, Math.min(255, c[1] + noise));
      rgba[i + 2] = Math.max(0, Math.min(255, c[2] + noise));
      rgba[i + 3] = 255;
    }
  }
  if (blur > 0) {
    const src = Buffer.from(rgba);
    for (let v = 0; v < H; v++) {
      for (let u = 0; u < W; u++) {
        for (let ch = 0; ch < 3; ch++) {
          let s = 0;
          let n = 0;
          for (let dv = -blur; dv <= blur; dv++) {
            for (let du = -blur; du <= blur; du++) {
              const uu = u + du;
              const vv = v + dv;
              if (uu < 0 || vv < 0 || uu >= W || vv >= H) continue;
              s += src[(vv * W + uu) * 4 + ch];
              n++;
            }
          }
          rgba[(v * W + u) * 4 + ch] = s / n;
        }
      }
    }
  }
  return jpeg.encode({ data: rgba, width: W, height: H }, 70).data;
}

function scan(lidar, t, blocked) {
  const { p, yaw } = pose(t);
  const qb = qaxis([0, 0, 1], yaw);
  const o = add(p, qrot(qb, lidar.pos));
  const qTrue = qmul(qb, qaxis([0, 0, 1], lidar.trueYaw));
  const buf = Buffer.alloc(lidar.rings * lidar.az * 16);
  let n = 0;
  for (let r = 0; r < lidar.rings; r++) {
    const el = ((lidar.elev[0] + ((lidar.elev[1] - lidar.elev[0]) * r) / (lidar.rings - 1)) * Math.PI) / 180;
    for (let a = 0; a < lidar.az; a++) {
      const az = (a / lidar.az) * 2 * Math.PI - Math.PI;
      if (blocked && az > blocked[0] && az < blocked[1]) continue;
      const local = [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)];
      // Skip rays that would hit the car itself.
      const hit = cast(o, qrot(qTrue, local), 70);
      if (!hit || hit.d < 1.5) continue;
      const d = hit.d + gauss() * 0.01;
      buf.writeFloatLE(local[0] * d, n * 16);
      buf.writeFloatLE(local[1] * d, n * 16 + 4);
      buf.writeFloatLE(local[2] * d, n * 16 + 8);
      buf.writeFloatLE(hit.intensity + rand() * 0.1, n * 16 + 12);
      n++;
    }
  }
  return { data: buf.subarray(0, n * 16), n };
}

// ---------- writing ----------
const chunks = [];
let position = 0n;
const writer = new McapWriter({
  writable: {
    write: async (b) => {
      chunks.push(Buffer.from(b));
      position += BigInt(b.byteLength);
    },
    position: () => position,
  },
  chunkSize: 2 * 1024 * 1024,
  compressChunk: (data) => ({ compression: "zstd", compressedData: zstdCompressSync(data) }),
});
await writer.start({ profile: "ros2", library: "dataquality demo generator" });

const T0 = 1769857500; // 31 January 2026, around the time of the talk
const stampOf = (t) => {
  const ns = BigInt(Math.round(t * 1e9));
  return { sec: T0 + Number(ns / 1000000000n), nanosec: Number(ns % 1000000000n) };
};
const nsOf = (t) => BigInt(T0) * 1000000000n + BigInt(Math.round(t * 1e9));
const channels = new Map();
const pending = [];
async function channel(topic, type) {
  const defs = parse(SCHEMAS[type], { ros2: true });
  const schemaId = await writer.registerSchema({ name: type, encoding: "ros2msg", data: Buffer.from(SCHEMAS[type]) });
  const id = await writer.registerChannel({ topic, schemaId, messageEncoding: "cdr", metadata: new Map() });
  channels.set(topic, { id, w: new MessageWriter(defs), seq: 0 });
}
function publish(topic, logT, msg) {
  const ch = channels.get(topic);
  pending.push({ channelId: ch.id, sequence: ch.seq++, logTime: nsOf(logT), publishTime: nsOf(logT - 0.0005), data: ch.w.writeMessage(msg) });
}
const header = (t, frame) => ({ stamp: stampOf(t), frame_id: frame });
const vec = (v) => ({ x: v[0], y: v[1], z: v[2] });
const quat = (q) => ({ x: q[0], y: q[1], z: q[2], w: q[3] });
const zeros = (n) => new Array(n).fill(0);

for (const c of cams) {
  await channel(`/camera/${c.name}/image/compressed`, "sensor_msgs/msg/CompressedImage");
  await channel(`/camera/${c.name}/camera_info`, "sensor_msgs/msg/CameraInfo");
}
for (const l of lidars) await channel(`/lidar/${l.name}/points`, "sensor_msgs/msg/PointCloud2");
await channel("/tf", "tf2_msgs/msg/TFMessage");
await channel("/tf_static", "tf2_msgs/msg/TFMessage");
await channel("/odom", "nav_msgs/msg/Odometry");
await channel("/localization/pose", "geometry_msgs/msg/PoseStamped");
await channel("/imu/data", "sensor_msgs/msg/Imu");
await channel("/gps/fix", "sensor_msgs/msg/NavSatFix");

const DURATION = 16;
publish("/tf_static", 0.01, {
  transforms: [
    ...cams.map((c) => ({ header: header(0, "base_link"), child_frame_id: c.frame, transform: { translation: vec(c.pos), rotation: quat(c.q) } })),
    ...lidars.map((l) => ({ header: header(0, "base_link"), child_frame_id: l.frame, transform: { translation: vec(l.pos), rotation: quat(qaxis([0, 0, 1], l.yaw)) } })),
    { header: header(0, "base_link"), child_frame_id: "imu_link", transform: { translation: vec([0, 0, 0.5]), rotation: quat([0, 0, 0, 1]) } },
    { header: header(0, "base_link"), child_frame_id: "gps_link", transform: { translation: vec([0, 0, 1.6]), rotation: quat([0, 0, 0, 1]) } },
  ],
});

// 50 Hz: tf, odometry, localisation. 100 Hz: imu. 5 Hz: gps.
for (let i = 0; i * 0.02 < DURATION; i++) {
  const t = i * 0.02;
  const { p, yaw } = pose(t);
  const q = qaxis([0, 0, 1], yaw);
  publish("/tf", t + 0.001, { transforms: [{ header: header(t, "map"), child_frame_id: "base_link", transform: { translation: vec(p), rotation: quat(q) } }] });
  publish("/odom", t + 0.002, {
    header: header(t, "map"),
    child_frame_id: "base_link",
    pose: { pose: { position: vec(p), orientation: quat(q) }, covariance: zeros(36) },
    twist: { twist: { linear: vec([SPEED, 0, 0]), angular: vec([0, 0, OMEGA]) }, covariance: zeros(36) },
  });
  // DEFECT: the localisation jumps 6 m sideways at t = 10 s (a relocalisation "teleport").
  const jump = t >= 10 ? qrot(q, [0, 6, 0]) : [0, 0, 0];
  publish("/localization/pose", t + 0.004, { header: header(t, "map"), pose: { position: vec(add(p, jump)), orientation: quat(q) } });
}
for (let i = 0; i * 0.01 < DURATION; i++) {
  const t = i * 0.01;
  // DEFECT: the IMU runs on its own clock, 2.3 s ahead of everything else.
  publish("/imu/data", t + 0.001, {
    header: header(t + 2.3, "imu_link"),
    orientation: quat(qaxis([0, 0, 1], pose(t).yaw)),
    orientation_covariance: zeros(9),
    angular_velocity: vec([gauss() * 0.002, gauss() * 0.002, OMEGA + gauss() * 0.002]),
    angular_velocity_covariance: zeros(9),
    linear_acceleration: vec([gauss() * 0.05, SPEED * OMEGA + gauss() * 0.05, 9.81 + gauss() * 0.05]),
    linear_acceleration_covariance: zeros(9),
  });
}
for (let i = 0; i * 0.2 < DURATION; i++) {
  const t = i * 0.2;
  const { p } = pose(t);
  // DEFECT: GPS stamps count from boot, i.e. January 1970.
  const ns = BigInt(Math.round((t + 42) * 1e9));
  publish("/gps/fix", t + 0.03, {
    header: { stamp: { sec: Number(ns / 1000000000n), nanosec: Number(ns % 1000000000n) }, frame_id: "gps_link" },
    status: { status: 0, service: 1 },
    latitude: 50.8128 + p[1] / 111320,
    longitude: 4.3822 + p[0] / (111320 * Math.cos((50.8128 * Math.PI) / 180)),
    altitude: 80,
    position_covariance: zeros(9),
    position_covariance_type: 0,
  });
}

// 10 Hz cameras and lidars, captured together.
for (let i = 0; i * 0.1 < DURATION; i++) {
  const t = i * 0.1;
  for (const c of cams) {
    // DEFECT: front_right drops a burst of frames around t = 6 s, and a single frame at t = 12.3 s.
    if (c.name === "front_right" && ((t > 5.95 && t < 7.15) || i === 123)) continue;
    // DEFECT: front_left goes out of focus between t = 9 s and 11 s.
    const blur = c.name === "front_left" && t >= 9 && t < 11 ? 3 : 0;
    // DEFECT: the front camera stamps its images 150 ms after they were really taken.
    const captureT = c.name === "front" ? t - 0.15 : t;
    const latency = 0.03 + rand() * 0.004;
    publish(`/camera/${c.name}/image/compressed`, t + latency, { header: header(t, c.frame), format: "jpeg", data: render(c, captureT, blur) });
    publish(`/camera/${c.name}/camera_info`, t + latency, {
      header: header(t, c.frame),
      height: H,
      width: W,
      distortion_model: "plumb_bob",
      d: [0, 0, 0, 0, 0],
      k: [FX, 0, W / 2, 0, FX, H / 2, 0, 0, 1],
      r: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      p: [FX, 0, W / 2, 0, 0, FX, H / 2, 0, 0, 0, 1, 0],
      binning_x: 0,
      binning_y: 0,
      roi: { x_offset: 0, y_offset: 0, height: 0, width: 0, do_rectify: false },
    });
  }
  for (const l of lidars) {
    // DEFECT: something covers a 40 degree sector of the top lidar between t = 8 s and 12 s.
    const blocked = l.name === "top" && t >= 8 && t < 12 ? [(100 * Math.PI) / 180, (140 * Math.PI) / 180] : undefined;
    const s = scan(l, t, blocked);
    publish(`/lidar/${l.name}/points`, t + 0.05 + rand() * 0.003, {
      header: header(t, l.frame),
      height: 1,
      width: s.n,
      fields: ["x", "y", "z", "intensity"].map((name, k) => ({ name, offset: k * 4, datatype: 7, count: 1 })),
      is_bigendian: false,
      point_step: 16,
      row_step: s.n * 16,
      data: s.data,
      is_dense: true,
    });
  }
}

pending.sort((a, b) => (a.logTime < b.logTime ? -1 : a.logTime > b.logTime ? 1 : 0));
for (const m of pending) await writer.addMessage(m);
await writer.addMetadata({ name: "recording", metadata: new Map([["robot", "demo-car-01"], ["operator", "generated"]]) });
await writer.end();
const out = Buffer.concat(chunks);
writeFileSync(new URL("../public/demo.mcap", import.meta.url), out);
console.log(`demo.mcap: ${(out.length / 1e6).toFixed(1)} MB, ${pending.length} messages`);
