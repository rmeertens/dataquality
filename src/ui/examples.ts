export interface Example {
  robot: string;
  title: string;
  sensors: string;
  size: string;
  license: string;
  url: string;
  source: string;
  file: string;
}

// Open recordings, fetched straight from their host by the browser. Each one was loaded in the checker before being listed.
export const EXAMPLES: Example[] = [
  {
    robot: "Synthetic car",
    title: "Demo recording with deliberate faults",
    sensors: "4 cameras, LiDAR, IMU, GPS, TF. Dropped frames, blur, wrong epoch, localisation jump, blocked LiDAR sector.",
    size: "11 MB",
    license: "generated",
    url: "demo.mcap",
    source: "https://github.com/rmeertens/dataquality/blob/main/scripts/make-demo.mjs",
    file: "demo.mcap",
  },
  {
    robot: "Car",
    title: "KITTI raw drive 0060",
    sensors: "Front camera, Velodyne LiDAR, IMU, odometry, TF.",
    size: "243 MB",
    license: "CC BY-NC-SA 3.0",
    url: "https://huggingface.co/datasets/WEAP26/KITTI_mcap/resolve/main/2011_09_26_drive_0060/2011_09_26_drive_0060_0.mcap",
    source: "https://huggingface.co/datasets/WEAP26/KITTI_mcap",
    file: "kitti_drive_0060.mcap",
  },
  {
    robot: "Quadruped",
    title: "GrandTour (ANYmal) 10 s clip",
    sensors: "3 fisheye cameras, 2 LiDARs, TF with calibrated extrinsics.",
    size: "119 MB",
    license: "MIT",
    url: "https://huggingface.co/datasets/lightly-ai/grand_tour_mcap_clips/resolve/main/grand_tour_2024-11-02-17-43-10.mcap",
    source: "https://huggingface.co/datasets/lightly-ai/grand_tour_mcap_clips",
    file: "grand_tour_anymal.mcap",
  },
  {
    robot: "Humanoid",
    title: "Unitree G1 IKEA assembly episode",
    sensors: "Head and wrist cameras (RGB + IR), joint states and commands. No calibration or TF in the file.",
    size: "41 MB",
    license: "CC BY 4.0",
    url: "https://huggingface.co/datasets/BitRobot/2026-humanoid-ikea-assembly-challenge/resolve/main/episode_2026-05-08_10-45-40/episode_0001/episode_0001.mcap",
    source: "https://huggingface.co/datasets/BitRobot/2026-humanoid-ikea-assembly-challenge",
    file: "g1_ikea_episode.mcap",
  },
  {
    robot: "Robot arm",
    title: "DROID teleoperation episode",
    sensors: "Wrist and external cameras with depth, point clouds.",
    size: "14 MB",
    license: "CC BY 4.0",
    url: "https://huggingface.co/datasets/dgural/droid-mcap-demo/resolve/main/data/AUTOLab%2B0d4edc83%2B2023-10-21-20h-27m-01s.mcap",
    source: "https://huggingface.co/datasets/dgural/droid-mcap-demo",
    file: "droid_episode.mcap",
  },
  {
    robot: "Autonomous shuttle bus",
    title: "nuWay shuttle, 30 min waypoint run",
    sensors: "GPS, IMU, EKF odometry. Good for rate, gap and trajectory checks.",
    size: "72 MB",
    license: "MIT",
    url: "https://huggingface.co/datasets/xrkong/nuway_rosbag/resolve/main/rosbag2_2024_09_03-10_05_53_waypoints/rosbag2_2024_09_03-10_05_53_0.mcap",
    source: "https://huggingface.co/datasets/xrkong/nuway_rosbag",
    file: "nuway_shuttle.mcap",
  },
  {
    robot: "Underwater ROV",
    title: "NTNU BlueROV2, fjord run",
    sensors: "5 cameras (H.264 video, timing only), IMU, barometer, poses.",
    size: "118 MB",
    license: "BSD-3-Clause",
    url: "https://huggingface.co/datasets/Voxel51/NTNU-Underwater-Multicam/resolve/main/data/fjord/fjord_1.fo.mcap",
    source: "https://huggingface.co/datasets/Voxel51/NTNU-Underwater-Multicam",
    file: "ntnu_fjord_1.mcap",
  },
  {
    robot: "Lunar rover (simulated)",
    title: "MARE lunar rover episode",
    sensors: "IMU, odometry, TF, camera infos. Tiny file, no images.",
    size: "2 MB",
    license: "CC BY 4.0",
    url: "https://huggingface.co/datasets/raulcastar/mare-lunar-rover-dataset/resolve/main/bags/map_007_ep02.mcap",
    source: "https://huggingface.co/datasets/raulcastar/mare-lunar-rover-dataset",
    file: "mare_lunar_rover.mcap",
  },
];
