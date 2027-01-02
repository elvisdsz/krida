// Live tuning for landmark smoothing. The engine runs with `smoothing: false`, and the page applies
// the filter itself, so settings change instantly and the raw landmarks can be drawn alongside.

import { Session, OneEuroFilter, VisionEngineDefaults, fitCanvasToVideo } from "../dist/index.mjs";

const WASM_PATH = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm";
const HAND_LANDMARKER_MODEL_PATH =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const POSE_LANDMARKER_MODEL_PATH =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

const PLOT_WINDOW_MS = 3000;
const STEADINESS_WINDOW_MS = 1000;

const params = new URLSearchParams(location.search);
const task = params.get("task") === "pose" ? "pose" : "hand";
const inferenceThread = params.get("inferenceThread") === "worker" ? "worker" : "main";
const delegate = params.get("delegate") === "CPU" ? "CPU" : "GPU";
// Index fingertip for hands, right wrist for pose.
const trackedIndex = task === "hand" ? 8 : 16;
const trackedName = task === "hand" ? "index fingertip" : "right wrist";

const video = document.getElementById("webcam");
const canvas = document.getElementById("canvas");
const plot = document.getElementById("plot");
const status = document.getElementById("status");
const setup = document.getElementById("setup");
const steadinessEl = document.getElementById("steadiness");
const configEl = document.getElementById("config");

// Slider position (0 to 1000) <-> value. Log scales give fine control near the low end.
const log = (min, max) => ({
  toValue: (p) => min * (max / min) ** (p / 1000),
  toPosition: (v) => (1000 * Math.log(v / min)) / Math.log(max / min),
});
const SLIDERS = {
  minCutoff: { ...log(0.01, 10), digits: 3 },
  // 0 at the far left, then logarithmic from 0.1.
  beta: {
    toValue: (p) => (p === 0 ? 0 : log(0.1, 200).toValue(p)),
    toPosition: (v) => (v <= 0 ? 0 : Math.max(1, log(0.1, 200).toPosition(v))),
    digits: 2,
  },
  dCutoff: { ...log(0.1, 10), digits: 2 },
};

const defaults = VisionEngineDefaults.smoothing[task];
const initialSettings = () => ({
  enabled: true,
  minCutoff: defaults.minCutoff,
  beta: defaults.beta,
  dCutoff: defaults.dCutoff,
});
let settings = initialSettings();

// One filter per tracked subject, as the engine does.
let filters = [];

function smooth(result) {
  if (!settings.enabled) return result.landmarks;
  const { minCutoff, beta, dCutoff } = settings;
  const subjects = result.landmarks;
  while (filters.length < subjects.length) {
    filters.push(new OneEuroFilter({ minCutoff, beta, dCutoff }));
  }
  for (let i = subjects.length; i < filters.length; i++) filters[i].reset();
  return subjects.map((landmarks, i) => filters[i].filter(landmarks, result));
}

function round(value, digits) {
  return Number(value.toPrecision(digits));
}

function configText() {
  const { enabled, minCutoff, beta, dCutoff } = settings;
  if (!enabled) return "false";
  return `{ minCutoff: ${round(minCutoff, 3)}, beta: ${round(beta, 3)}, dCutoff: ${round(dCutoff, 3)} }`;
}

// ---- Controls ----

const enabledInput = document.getElementById("enabled");

function syncControls() {
  enabledInput.checked = settings.enabled;
  for (const group of document.querySelectorAll("[data-for]")) {
    group.hidden = !settings.enabled;
  }
  for (const [name, slider] of Object.entries(SLIDERS)) {
    document.getElementById(name).value = slider.toPosition(settings[name]);
    document.getElementById(`${name}-value`).textContent = round(settings[name], slider.digits);
  }
  configEl.textContent = `smoothing: { ${task}: ${configText()} }`;
}

function applySettings(changes) {
  settings = { ...settings, ...changes };
  filters = [];
  syncControls();
}

enabledInput.addEventListener("change", () => applySettings({ enabled: enabledInput.checked }));
for (const [name, slider] of Object.entries(SLIDERS)) {
  const input = document.getElementById(name);
  input.addEventListener("input", () =>
    applySettings({ [name]: slider.toValue(Number(input.value)) }),
  );
}
document
  .getElementById("reset-btn")
  .addEventListener("click", () => applySettings(initialSettings()));

const copyBtn = document.getElementById("copy-btn");
copyBtn.addEventListener("click", () => {
  const done = (text) => {
    copyBtn.textContent = text;
    setTimeout(() => (copyBtn.textContent = "Copy config"), 1500);
  };
  navigator.clipboard?.writeText(configEl.textContent).then(
    () => done("Copied!"),
    () => done("Failed, copy manually"),
  ) ?? done("Failed, copy manually");
});

syncControls();

// ---- Drawing ----

/** Recent positions of the tracked landmark of the first subject, in pixels. */
let history = [];

function drawLandmarks(ctx, landmarks, color, radius) {
  ctx.fillStyle = color;
  for (const { x, y } of landmarks) {
    ctx.beginPath();
    ctx.arc(x * canvas.width, y * canvas.height, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawPlot() {
  const ctx = plot.getContext("2d");
  const { width, height } = plot;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#666";
  ctx.font = "11px sans-serif";
  ctx.fillText(`${trackedName} x over the last ${PLOT_WINDOW_MS / 1000} s`, 8, 14);
  if (history.length < 2) return;

  const now = history[history.length - 1].t;
  const xs = history.flatMap((h) => [h.raw, h.smoothed]);
  const min = Math.min(...xs) - 5;
  const max = Math.max(...xs) + 5;
  const toX = (t) => width - ((now - t) / PLOT_WINDOW_MS) * width;
  const toY = (v) => height - 8 - ((v - min) / (max - min)) * (height - 28);

  for (const [key, color] of [
    ["raw", "#888"],
    ["smoothed", "#6cf"],
  ]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = key === "raw" ? 1 : 2;
    ctx.beginPath();
    history.forEach((h, i) => (i === 0 ? ctx.moveTo : ctx.lineTo).call(ctx, toX(h.t), toY(h[key])));
    ctx.stroke();
  }
}

function std(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
}

function updateSteadiness() {
  const recent = history.filter((h) => h.t >= history[history.length - 1].t - STEADINESS_WINDOW_MS);
  if (recent.length < 10) {
    steadinessEl.textContent = "-";
    return;
  }
  // Spread around the mean position, in pixels.
  const spread = (xKey, yKey) =>
    Math.hypot(std(recent.map((h) => h[xKey])), std(recent.map((h) => h[yKey])));
  const raw = spread("raw", "rawY");
  const smoothed = spread("smoothed", "smoothedY");
  const ratio = raw > 0 ? Math.round((100 * smoothed) / raw) : 100;
  steadinessEl.textContent = `Hold still: the smoothed ${trackedName} moves ${ratio}% as much as raw (last ${STEADINESS_WINDOW_MS / 1000} s, ${raw.toFixed(1)} px raw).`;
}

let lastTimeMs = -1;

const tuningScene = {
  ctx: canvas.getContext("2d"),
  onStart() {
    status.textContent = `Ready. Show your ${task === "hand" ? "hand" : "body"}. Move the ${trackedName} left and right, then hold it still.`;
  },
  onFrame(frameResult) {
    const result = frameResult[task];
    // In worker mode a frame can repeat the previous result; filter each result once.
    if (!result || result.startTimeMs === lastTimeMs) return;
    lastTimeMs = result.startTimeMs;

    const smoothed = smooth(result);
    const ctx = this.ctx;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const landmarks of result.landmarks) drawLandmarks(ctx, landmarks, "#888", 2.5);
    for (const landmarks of smoothed) drawLandmarks(ctx, landmarks, "#6cf", 3.5);

    if (result.landmarks.length === 0) {
      history = [];
    } else {
      const raw = result.landmarks[0][trackedIndex];
      const out = smoothed[0][trackedIndex];
      const t = result.startTimeMs;
      history.push({
        t,
        raw: raw.x * canvas.width,
        rawY: raw.y * canvas.height,
        smoothed: out.x * canvas.width,
        smoothedY: out.y * canvas.height,
      });
      history = history.filter((h) => h.t >= t - PLOT_WINDOW_MS);
    }
    drawPlot();
    updateSteadiness();
  },
};

const taskLabel = task === "hand" ? "Hand" : "Pose";
setup.textContent = `${taskLabel} (${trackedName}), ${inferenceThread} thread, ${delegate}`;

fitCanvasToVideo(canvas, video);

new Session()
  .start({
    video,
    scenes: [tuningScene],
    visionEngineOptions: {
      handLandmarkerEnabled: task === "hand",
      poseLandmarkerEnabled: task === "pose",
      visionTaskFilesetPath: WASM_PATH,
      handLandmarkerModelPath: HAND_LANDMARKER_MODEL_PATH,
      poseLandmarkerModelPath: POSE_LANDMARKER_MODEL_PATH,
      delegate,
      inferenceThread,
      numHands: 1,
      smoothing: false,
    },
  })
  .catch((err) => {
    console.error(err);
    status.textContent = `Error: ${err.message}`;
  });
