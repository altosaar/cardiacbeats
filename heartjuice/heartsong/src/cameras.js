// Which camera: opens one, lists them all, changes at once, and remembers.
//
//   const cameras = new Cameras(video, pickerElement, {changed(track), failed(error)});
//   await cameras.open();        // inside or after a click; the remembered one, if it is there
//
// SPDX-License-Identifier: GPL-3.0-only

const KEY = 'heartsong.camera';
const SETTLE_MS = 1500;          // auto-exposure settles before it is locked

// Its id and its name: some browsers give a camera a new id on every visit
const recall = () => { try { return JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { return {}; } };
const remember = (id, label) => { try { localStorage.setItem(KEY, JSON.stringify({id, label})); } catch { /* blocked: not remembered */ } };
// "FaceTime HD Camera (3A71:F4B5)" → without the numbers
const nameOf = (label, i) => label?.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '') || `Camera ${i + 1}`;

export class Cameras {
  constructor(video, picker, {changed = () => {}, failed = () => {}} = {}) {
    Object.assign(this, {video, picker, changed, failed, track: null, id: null, exposure: '-', turn: 0});
    picker.addEventListener('change', e => { if (e.target.value !== this.id) this.open(e.target.value).catch(failed); });
    navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (this.track) this.list(); });
  }

  async open(id = null) {
    const turn = ++this.turn, known = recall(), want = id ?? known.id;
    const get = extra => navigator.mediaDevices.getUserMedia({video: {width: 640, height: 480, frameRate: 30, ...extra}, audio: false});
    let stream;
    try {
      stream = await get(want ? {deviceId: {exact: want}} : {facingMode: 'user'});
    } catch (e) {
      // The remembered camera is not plugged in: any other. A chosen one that fails says so
      if (id || !want || e.name === 'NotAllowedError') { if (id) this.list(); throw e; }
      stream = await get({facingMode: 'user'});
    }
    // Another may be chosen while this one is opening
    // Not the one that was chosen, but that one is here under another id
    if (!id && known.label && stream.getVideoTracks()[0].label !== known.label) {
      const same = (await navigator.mediaDevices.enumerateDevices()).find(d => d.kind === 'videoinput' && d.label === known.label);
      if (same) { stream.getTracks().forEach(t => t.stop()); stream = await get({deviceId: {exact: same.deviceId}}); }
    }
    if (turn !== this.turn) { stream.getTracks().forEach(t => t.stop()); return; }
    this.video.srcObject?.getTracks().forEach(t => t.stop());
    this.video.srcObject = stream;
    this.track = stream.getVideoTracks()[0];
    this.id = this.track.getSettings().deviceId ?? want;
    if (id) remember(this.id, this.track.label);
    this.track.addEventListener('ended', () => { if (turn === this.turn) this.open().catch(this.failed); });
    await this.video.play();
    this.changed(this.track);
    await this.list();
    setTimeout(async () => { if (turn === this.turn) this.exposure = await lockExposure(this.track); }, SETTLE_MS);
  }

  // One camera: its name. Several: a menu, on the one in use
  async list() {
    const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    const i = all.findIndex(d => d.deviceId === this.id);
    this.names = all.map((d, k) => nameOf(d.label, k));
    let el;
    if (all.length > 1) {
      el = document.createElement('select');
      el.setAttribute('aria-label', 'Camera');
      el.append(...all.map((d, k) => new Option(this.names[k], d.deviceId, k === i, k === i)));
    } else {
      el = document.createElement('span');
      el.textContent = nameOf(this.track.label, 0);
    }
    this.picker.replaceChildren(el);
    this.picker.hidden = false;
  }
}

// Changes of exposure and white balance look like a pulse: held once they
// have settled, where the camera allows it (as the root's src/main.js)
async function lockExposure(track) {
  const caps = track.getCapabilities?.() ?? {}, set = track.getSettings(), adv = {};
  if (caps.exposureMode?.includes('manual') && set.exposureTime) Object.assign(adv, {exposureMode: 'manual', exposureTime: set.exposureTime});
  if (caps.whiteBalanceMode?.includes('manual') && set.colorTemperature) Object.assign(adv, {whiteBalanceMode: 'manual', colorTemperature: set.colorTemperature});
  if (!Object.keys(adv).length) return 'automatic: this camera cannot hold it';
  try {
    await track.applyConstraints({advanced: [adv]});
    return 'held';
  } catch (e) {
    return `automatic (${e.message})`;
  }
}
