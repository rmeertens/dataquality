/** The list of metrics distilled from the talk, and where each one is checked. */
export interface Metric {
  topic: string;
  talk?: string;
  /** Our own words, shown without quotation marks. */
  note?: string;
  automatic: string[];
  visual: string[];
}

export const TALK_URL = "https://archive.fosdem.org/2026/schedule/event/DJK8WL-calibrate-good-times/";

export const METRICS: Metric[] = [
  {
    topic: "Time between samples",
    talk: "Monitor time between samples: if there is a large gap between images you are probably dropping them. Put the check in place before you add sensors and your buffers overflow.",
    automatic: [
      "Rate of every topic (1 / median period) and whether it is periodic",
      "Jitter of the period",
      "Largest gap, number of gaps and estimated dropped messages, with the time of each burst",
      "Sensors that start late or stop early",
    ],
    visual: ["Timing: message timeline with gaps in red, period-over-time plot per topic"],
  },
  {
    topic: "Timestamps",
    talk: "Is your reference time common between sensors? Are you sure we are in 1 January 1970? Decide and understand what your timestamp represents: trigger, receive, publish or record time. Check all your timestamping code.",
    automatic: [
      "Sensor messages carry a header stamp at all",
      "Stamps that are zero or on another epoch than the recording (1970, time since boot)",
      "Offset between header stamp and record time per topic, its spread and its drift: one common clock?",
      "Stamps that go backwards or repeat",
      "What the stamp looks like (acquisition vs. receive time), and whether publish_time differs from log_time",
      "Phase between cameras and lidars of the same rate: triggered together or free-running",
    ],
    visual: ["Timing: latency (log − stamp) over time per topic", "LiDAR on camera: time-offset slider to find a stamp that is off"],
  },
  {
    topic: "Calibration",
    talk: "Intrinsics and extrinsics. Log raw and store the calibration with the dataset.",
    automatic: [
      "Every camera has a CameraInfo / CameraCalibration, with a sane K, principal point, distortion and matching resolution",
      "Intrinsics that look like nominal values, or change mid-recording",
      "All sensor frames are connected in one transform tree; identity (placeholder) extrinsics; invalid quaternions",
    ],
    visual: ["LiDAR on camera", "Ground projection", "Frames: transform tree in 3D"],
  },
  {
    topic: "Coordinate systems",
    talk: "Understand which coordinate system you are using; mistakes upon mistakes cancel out. Is that sensor the sensor you think, e.g. left/right? Right side up?",
    automatic: [
      "IMU gravity axis and magnitude: is z up, are the units m/s²",
      "Cameras and lidars named left/right/front/rear are mounted and looking that way (ISO 8855: x forward, y left, z up)",
      "Camera frames follow the optical convention and are not upside down",
      "The robot moves along +x of its own frame",
    ],
    visual: ["Frames: axes of every frame (x red, y green, z blue)", "Cameras: all cameras side by side"],
  },
  {
    topic: "Cameras",
    talk: "Automate cheap checks: blur, FPS, drops, occlusion. Are your sensors clean, working, attached?",
    automatic: [
      "Sharpness (variance of the Laplacian) over time, frames far softer than usual",
      "Contrast (flat, washed-out frames), colour cast, one camera exposed differently from the rest",
      "Exposure: brightness, crushed blacks, blown highlights",
      "Frozen (repeated) frames and resolution changes",
      "Regions of the image that never show any texture (blocked or dirty lens)",
    ],
    visual: ["Cameras: every camera at the same instant, sharpness and brightness trends, blend two cameras (stereo)"],
  },
  {
    topic: "LiDAR",
    talk: "Common issues: bad lidar-to-vehicle and lidar-to-lidar calibration, dirty or blocked lidar not detected, unrealistic expectations of point density. It is hard to show 3D problems on a 2D screen.",
    automatic: [
      "Valid points per scan, scans with far fewer returns, slow decline (dirt)",
      "Returns on the robot's own body, intensity actually filled in, per-point timestamps for de-skewing",
      "Share of invalid (NaN / zero) points",
      "Azimuth sectors that are blind all the time, or lose their returns for a while",
      "Range actually achieved: median, 95th percentile, farthest return",
    ],
    visual: ["LiDAR 3D: all lidars in one frame, coloured per sensor, with accumulation over time", "Cross-checks: LiDAR on camera, Ground projection"],
  },
  {
    topic: "Cross-visualisation",
    talk: "Visualise sensors with respect to each other: plot lidar points on the camera; project cameras down to the ground and see whether they flow over into each other.",
    automatic: ["Not automatable: these are the checks you do by eye"],
    visual: ["LiDAR on camera", "Ground projection: all cameras warped onto the ground plane, with lidar on top", "Cameras: blend two cameras"],
  },
  {
    topic: "Start and end of runs",
    talk: "Does the robot start the next run where the previous one ended, or does it magically teleport?",
    automatic: [
      "Position jumps within a run on every pose, odometry and GPS topic",
      "Whether the robot is at rest when the recording starts and stops",
      "Start and end position, distance travelled",
      "With several files dropped: distance between the end of one run and the start of the next",
    ],
    visual: ["Trajectory: path of every run with start, end and jumps"],
  },
  {
    topic: "Versioned artifacts",
    talk: "Version artifacts: configs + calibrations + datasets + code revisions.",
    automatic: ["Calibration, configuration and code revision are present in topics, MCAP metadata or attachments"],
    visual: [],
  },
  {
    topic: "More timing and calibration checks",
    note: "Know what your timestamps represent, log raw data, and know your bandwidth.",
    automatic: [
      "Messages delivered in bursts although the sensor stamps are even",
      "Stamps in the future, clock steps mid-run, varying recording latency",
      "Truncated or nearly empty messages, judged on the size of every message",
      "Data rate per topic, ROS 2 QoS next to the drops, image vs camera info counts",
      "Field of view from the intrinsics, raw vs rectified vs lossy images",
      "Sensor positions (copied or implausible extrinsics), moving transforms that stall",
      "The same data recorded under two topic names",
    ],
    visual: ["Timing: every plot and the timeline zoom together (drag, scroll, double-click to reset)"],
  },
  {
    topic: "Consistency over the whole run",
    note: "A sensor that is fine on average can still be wrong for a minute, and a calibration can contradict itself.",
    automatic: [
      "Rate per 10 windows of the recording: slow stretches and drift over time",
      "Achieved rate against the nearest standard sensor rate",
      "Left and right cameras: paired frames and stamp difference",
      "Resolution of the stamps; stamps that are counted out rather than measured",
      "Camera info: distortion model vs coefficients, K vs P, rotation matrix, skew",
      "Stereo pairs: baseline from P or TF, matching intrinsics",
      "Frame names: leading slash, whitespace, names differing only in case, sensors without a frame",
      "Two cameras showing the same picture, exposure hunting, one camera softer than its siblings",
      "Point cloud fields (intensity, ring, per-point time), half or double sweeps per message",
      "Topic names, recording length, camera info without its camera",
    ],
    visual: ["Timing", "Cameras", "Frames"],
  },
  {
    topic: "IMU, GNSS and odometry (beyond the talk)",
    note: "The signals localisation is built on have to be alive, finite and consistent with each other.",
    automatic: [
      "IMU: stuck, constant, clipped or NaN samples; placeholder covariances; invalid orientation",
      "GNSS: fix lost, 0°/0° or NaN positions, reported accuracy",
      "Poses: NaN positions, non-unit quaternions, impossible speed or acceleration",
      "Odometry velocity integrated vs distance from its own positions",
      "Distance travelled according to each position source",
      "IMU rate, GNSS positions that freeze or jump in altitude, robot height and tilt",
    ],
    visual: ["Trajectory: scroll to zoom, drag to pan"],
  },
  {
    topic: "Robot state and self-reports (beyond the talk)",
    note: "The robot often already told you what was wrong.",
    automatic: ["Joint positions that jump, never move or are NaN", "Warnings and errors in diagnostics", "Errors in /rosout and other log topics", "Battery level and voltage", "Commands recorded next to the state", "Robot model (URDF) stored with the joints"],
    visual: [],
  },
];
