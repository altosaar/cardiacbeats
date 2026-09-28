// Face detector worker: hosts one detector module and answers each frame
// with the face (or null), stamped with that frame's capture time.

import {detectScaled, warmUp} from './detectors/scale.js';

let detector = null;

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    try {
      const {create} = await import(`./detectors/${data.detector}.js`);
      detector = await create();
      warmUp(detector);
      const bytes = performance.getEntriesByType('resource').reduce((a, e) => a + (e.transferSize || e.encodedBodySize || 0), 0);
      self.postMessage({type: 'ready', downloadBytes: bytes});
    } catch (e) {
      self.postMessage({type: 'error', message: String(e?.message || e)});
    }
  } else if (data.type === 'detect') {
    self.postMessage({type: 'face', captureTime: data.captureTime, ...await detectScaled(detector, data.bitmap)});
  }
};
