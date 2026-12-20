# MCAP data quality

Drop an MCAP recording into the browser and get the data-quality checks from the FOSDEM 2026 talk
[Calibrate good times! The tools and methods to get top-notch robot data](https://archive.fosdem.org/2026/schedule/event/DJK8WL-calibrate-good-times/)
by Sam Pfeiffer and Roland Meertens. Everything runs client-side; files are never uploaded.

Live at https://dataquality.meertens.dev

## Metrics

| Topic from the talk | Automatic checks | Visual check (tab) |
| --- | --- | --- |
| Time between samples | Rate per topic, periodicity, jitter, largest gap, estimated drops with their time, sensors starting late / stopping early | Timing: message timeline, period and latency plots |
| Timestamps | Header stamp present, epoch (1970 / time since boot), offset, spread and drift against record time, backwards / duplicate stamps, publish vs. log time, phase between cameras and lidars | Timing; time-offset slider in LiDAR on camera |
| Calibration | CameraInfo present and plausible, matches image size, changes mid-recording; one connected transform tree, identity extrinsics, invalid quaternions | LiDAR on camera, Ground projection, Frames |
| Coordinate systems | IMU gravity axis and units, left/right/front/rear sensors mounted where their name says, optical-frame convention, robot moves along +x | Frames, Cameras |
| Cameras | Sharpness (variance of Laplacian), exposure, frozen frames, resolution changes, permanently textureless regions | Cameras: all cameras at one instant, trends, blend two cameras |
| LiDAR | Valid points per scan, invalid share, blind or temporarily blocked azimuth sectors, achieved range | LiDAR 3D: all lidars in one frame, accumulation, sector heat map |
| Cross-visualisation | – | LiDAR on camera, Ground projection (all cameras warped to the ground plane) |
| Start and end of runs | Position jumps, start/end, distance; with several files: does each run start where the previous ended | Trajectory |
| Versioned artifacts | Calibration, configuration and code revision present in topics, metadata or attachments | – |
| File health | Index/summary, compression, empty or undecodable topics | – |

Supported: ROS 1, ROS 2 (CDR), protobuf and JSON messages using the common `sensor_msgs`, `geometry_msgs`, `nav_msgs`, `tf2_msgs` and `foxglove.*` schemas; zstd and lz4 chunks; indexed and unindexed files.

## Development

```
npm install
npm run dev
npm run build
node scripts/make-demo.mjs   # regenerates public/demo.mcap, a synthetic recording with deliberate faults
```

Pushing to `main` deploys to GitHub Pages via `.github/workflows/pages.yml`.

## Open example recordings

The landing page offers one-click open recordings (car, quadruped, humanoid, robot arms, shuttle bus, underwater ROV, lunar rover, two drones, warehouse AMR, Unitree Go2, dexterous hands, handheld RGB-D rig, nuScenes and aiMotive self-driving cars, ROBOTIS arms), downloaded by the browser straight from Hugging Face. The list with sources and licences is in `src/ui/examples.ts`. Any CORS-enabled MCAP can also be opened with `?url=https://…/file.mcap`.

## Zooming

Every time plot and the Timing timeline share one zoom window: drag sideways to select a time range, scroll to zoom around the pointer, shift+scroll to pan, double-click to reset. The Trajectory tab zooms with scroll and pans with drag.
