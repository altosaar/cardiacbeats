import {Heartbeat} from './heartbeat.js';
import {Panel} from './panel.js';

const OPENCV_URI = "vendor/opencv.js@3.4.20/opencv.js";
const OPENCV_INTEGRITY = "sha384-1rZMCVw5pOKs9Rx3Xla/6PPsPp2UDTAuSRyjHscSdU+VdQRHVCE49TGLrnCWM8eU";
const HAARCASCADE_URI = "haarcascade_frontalface_alt.xml"
const params = new URLSearchParams(location.search);
const flags = {
  capture: params.get('capture') || 'interval',
  render: params.get('render') || 'imshow',
  dsp: params.get('dsp') || 'opencv',
  compat: params.get('compat') === '1',
  detector: params.get('detector') || 'haar',
};

// Load opencv when needed
async function loadOpenCv(uri) {
  return new Promise(function(resolve, reject) {
    var tag = document.createElement('script');
    tag.src = uri;
    tag.integrity = OPENCV_INTEGRITY;
    tag.async = true;
    tag.onload = () => {
      cv['onRuntimeInitialized'] = () => resolve();
    };
    tag.onerror = () => reject(new URIError("opencv didn't load correctly."));
    document.head.append(tag);
  });
}

const budgets = await (await fetch(matchMedia('(pointer: coarse)').matches ? 'budgets/phone.json' : 'budgets/desktop.json')).json();
const video = document.getElementById("webcam");
const legacyCanvas = document.getElementById("canvas");
let demo = new Heartbeat("webcam", "canvas", HAARCASCADE_URI, 30, 6, 250, {keepAll: params.has('record'), ...flags});
window.hr = demo;
const panel = new Panel(document.getElementById("panel"), demo, {
  video, legacyCanvas, budgets, flags,
  onStart: async () => {
    panel.startButton.disabled = true;
    panel.log('loading opencv');
    await loadOpenCv(OPENCV_URI);
    await demo.init();
    panel.log('camera started');
  },
  onSelfTest: () => panel.log('self-test not available yet'),
});
video.hidden = flags.render === 'imshow';
legacyCanvas.hidden = flags.render !== 'imshow';
