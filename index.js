import {Heartbeat} from './heartbeat.js';
import {METRICS} from './metrics.js';

const OPENCV_URI = "vendor/opencv.js@3.4.20/opencv.js";
const OPENCV_INTEGRITY = "sha384-1rZMCVw5pOKs9Rx3Xla/6PPsPp2UDTAuSRyjHscSdU+VdQRHVCE49TGLrnCWM8eU";
const HAARCASCADE_URI = "haarcascade_frontalface_alt.xml"
const params = new URLSearchParams(location.search);

// Load opencv when needed
async function loadOpenCv(uri) {
  return new Promise(function(resolve, reject) {
    console.log("starting to load opencv");
    var tag = document.createElement('script');
    tag.src = uri;
    tag.integrity = OPENCV_INTEGRITY;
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

// Render the metrics snapshot as a text table, 4 times a second
function renderMetrics(element, metrics) {
  const snapshot = metrics.snapshot();
  const f = v => v === undefined ? '' : v.toFixed(2).padStart(9);
  const lines = [`${'metric'.padEnd(22)}${'p50'.padStart(9)}${'p95'.padStart(9)}${'max'.padStart(9)}`];
  for (const [name] of METRICS) {
    const s = snapshot[name];
    if (!s) continue;
    lines.push(name.padEnd(22) + ('value' in s ? f(s.value) : f(s.p50) + f(s.p95) + f(s.max)));
  }
  element.textContent = lines.join("\n");
}

let demo = new Heartbeat("webcam", "canvas", HAARCASCADE_URI, 30, 6, 250, {keepAll: params.has('record')});
window.hr = demo;
var ready = loadOpenCv(OPENCV_URI);
ready.then(function() {
  demo.init();
  setInterval(() => renderMetrics(document.getElementById("stats"), demo.perf), 250);
});
