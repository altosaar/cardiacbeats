import {Heartbeat} from './heartbeat.js';

const OPENCV_URI = "https://docs.opencv.org/3.4/opencv.js";
const HAARCASCADE_URI = "haarcascade_frontalface_alt.xml"

// Load opencv when needed
async function loadOpenCv(uri) {
  return new Promise(function(resolve, reject) {
    console.log("starting to load opencv");
    var tag = document.createElement('script');
    tag.src = uri;
    tag.async = true;
    tag.type = 'text/javascript'
    tag.onload = () => {
      cv['onRuntimeInitialized'] = () => {
        console.log("opencv ready");
        resolve();
      }
    };
    tag.onerror = () => {
      throw new URIError("opencv didn't load correctly.");
    };
    var firstScriptTag = document.getElementsByTagName('script')[0];
    firstScriptTag.parentNode.insertBefore(tag, firstScriptTag);
  });
}

function mean(values) {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stdDev(values) {
  let m = mean(values);
  return Math.sqrt(values.reduce((a, b) => a + (b - m) * (b - m), 0) / values.length);
}

// Format rolling timing samples as "mean ± sd ms"
function formatMs(values) {
  if (!values.length) return "n/a";
  return `${mean(values).toFixed(2)} ± ${stdDev(values).toFixed(2)} ms`;
}

// Format rolling interval samples as a rate in Hz
function formatRate(intervals) {
  if (!intervals.length) return "n/a";
  return `${(1000 / mean(intervals)).toFixed(2)} Hz (interval ${formatMs(intervals)})`;
}

// Render realtime measurements once per display refresh
function renderStats(statsElement, stats) {
  let now = performance.now();
  let lines = [];
  if (stats.bpm === null) {
    lines.push("Heart rate:        n/a (need a face and a full signal window)");
  } else {
    lines.push(`Heart rate:        ${stats.bpm.toFixed(1)} BPM ` +
      `(bin width ${stats.bpmResolution.toFixed(2)} BPM, ` +
      `${(now - stats.lastUpdateTime).toFixed(0)} ms ago)`);
    lines.push(`RMSSD:             ${stats.rmssd.toFixed(2)} ms`);
  }
  lines.push(`Frame rate:        ${formatRate(stats.frameIntervals)}`);
  if (stats.newFrameFlags.length) {
    let newFrameRate = 1000 / mean(stats.frameIntervals) * mean(stats.newFrameFlags);
    lines.push(`  new camera frames ${newFrameRate.toFixed(2)} Hz`);
  }
  if (stats.estimatorFps !== null) {
    lines.push(`  estimator fps     ${stats.estimatorFps.toFixed(2)} Hz ` +
      `over ${stats.windowSec.toFixed(2)} s window`);
  }
  lines.push(`Update rate:       ${formatRate(stats.updateIntervals)}`);
  lines.push("Latency:");
  lines.push(`  capture to read   ${formatMs(stats.captureLatencies)}` +
    (stats.captureTimeSource ? ` (from ${stats.captureTimeSource})` : ""));
  lines.push(`  frame processing  ${formatMs(stats.frameProcessTimes)}`);
  lines.push(`  estimate compute  ${formatMs(stats.updateProcessTimes)}`);
  lines.push(`  capture to BPM    ${formatMs(stats.dataAges)}`);
  statsElement.textContent = lines.join("\n");
  requestAnimationFrame(() => renderStats(statsElement, stats));
}

let demo = new Heartbeat("webcam", "canvas", HAARCASCADE_URI, 30, 6, 250);
var ready = loadOpenCv(OPENCV_URI);
ready.then(function() {
  demo.init();
  renderStats(document.getElementById("stats"), demo.stats);
});
