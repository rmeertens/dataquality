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
  {
    robot: "Drone (event camera)",
    title: "Edged-USLAM DAVIS346 flight in the dark",
    sensors: "Event camera, greyscale frames, IMU, ground-truth pose. No LiDAR.",
    size: "168 MB",
    license: "CC BY 4.0",
    url: "https://huggingface.co/datasets/Voxel51/Edged-USLAM-Event-Camera/resolve/main/data/motion/dark_manual_filtered.fo.mcap",
    source: "https://huggingface.co/datasets/Voxel51/Edged-USLAM-Event-Camera",
    file: "edged_uslam_dark.mcap",
  },
  {
    robot: "Drone (LiDAR)",
    title: "Livox LiDAR odometry flight",
    sensors: "Livox LiDAR, two IMUs, odometry, motion capture. No cameras.",
    size: "189 MB",
    license: "CC BY 4.0",
    url: "https://huggingface.co/datasets/alvgaona/lidarodom/resolve/main/rosbag2_2026_02_27-13_48_26/rosbag2_2026_02_27-13_48_26_0.mcap",
    source: "https://huggingface.co/datasets/alvgaona/lidarodom",
    file: "lidarodom_flight.mcap",
  },
  {
    robot: "Warehouse AMR",
    title: "SEW multimodal AMR, indoor (7 s)",
    sensors: "RGB and thermal camera, time-of-flight, 4D radar, two 2D laser scanners, ultrasonic.",
    size: "8 MB",
    license: "CC BY-SA 4.0",
    url: "https://huggingface.co/datasets/Voxel51/SEW-Multimodal-AMR/resolve/main/data/indoor/Dataset_2024-07-24-15-55-45/episode.fo.mcap",
    source: "https://huggingface.co/datasets/Voxel51/SEW-Multimodal-AMR",
    file: "sew_amr_indoor.mcap",
  },
  {
    robot: "Hobby arm (simulated)",
    title: "SO-100 pick episode in MuJoCo",
    sensors: "2 cameras, joint states and commands.",
    size: "1 MB",
    license: "MIT",
    url: "https://huggingface.co/datasets/hanminhyeong/so100-rosbag2-mcap-lerobot-v3-reference/resolve/main/fixture/rosbag2_so100_sim/rosbag2_so100_sim.mcap",
    source: "https://huggingface.co/datasets/hanminhyeong/so100-rosbag2-mcap-lerobot-v3-reference",
    file: "so100_sim.mcap",
  },
];
