// The camera: opening it, choosing which, remembering the choice, and
// locking its exposure. No drawing and no gestures.
//
// SPDX-License-Identifier: GPL-3.0-only

const KEY = 'pulsekit.camera';
const SETTLE_MS = 1500;          // auto-exposure settles before it is locked

// By id and by name: some browsers give every visit new ids
const stored = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
const store = camera => { try { localStorage.setItem(KEY, JSON.stringify(camera)); } catch { /* blocked: not remembered */ } };

export class Camera {
  // onChange(): the list or the camera in use has changed
  constructor(video, onChange = () => {}) {
    Object.assign(this, {video, onChange, track: null, list: [], exposure: '-', id: null});
    navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (this.track) this.refresh(); });
  }

  get label() { return this.track?.label || 'Camera'; }

  // As the root page asks: 640×480 at 30 a second, which ME-rPPG knows
  request(id) {
    const video = {width: 640, height: 480, frameRate: 30, ...(id ? {deviceId: {exact: id}} : {facingMode: 'user'})};
    return navigator.mediaDevices.getUserMedia({video, audio: false});
  }

  // The remembered camera, or whichever the browser gives
  async open() {
    const chosen = stored();
    let stream = null;
    if (chosen?.id) stream = await this.request(chosen.id).catch(e => { if (e.name === 'NotAllowedError') throw e; return null; });
    await this.use(stream ?? await this.request(null));
    const same = !stream && chosen && this.label !== chosen.label && this.list.find(c => c.label === chosen.label);
    if (same) await this.choose(same.id).catch(() => {});
  }

  // Another camera, by its deviceId. If it does not open, the one in use stays
  async choose(id) {
    if (id === this.id) return;
    const stream = await this.request(id);
    await this.use(stream);
    store({id, label: this.label});
  }

  async use(stream) {
    const before = this.video.srcObject;
    this.video.srcObject = stream;
    this.track = stream.getVideoTracks()[0];
    this.id = this.track.getSettings().deviceId ?? null;
    for (const t of before?.getTracks() ?? []) t.stop();
    await this.video.play();
    await this.refresh();
    const track = this.track;
    this.exposure = 'settling';
    setTimeout(async () => { const e = await lockExposure(track); if (track === this.track) this.exposure = e; }, SETTLE_MS);
  }

  async refresh() {
    this.list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput')
      .map((d, i) => ({id: d.deviceId, label: d.label || `Camera ${i + 1}`}));
    this.onChange();
  }
}

// Auto-exposure and white balance changes look like pulse: locked once they
// have settled, where the camera allows it (as the root src/main.js)
async function lockExposure(track) {
  if (track.readyState !== 'live') return '-';
  const caps = track.getCapabilities?.() ?? {}, set = track.getSettings(), adv = {};
  if (caps.exposureMode?.includes('manual') && set.exposureTime) Object.assign(adv, {exposureMode: 'manual', exposureTime: set.exposureTime});
  if (caps.whiteBalanceMode?.includes('manual') && set.colorTemperature) Object.assign(adv, {whiteBalanceMode: 'manual', colorTemperature: set.colorTemperature});
  if (!Object.keys(adv).length) return 'auto (this camera cannot lock it)';
  try {
    await track.applyConstraints({advanced: [adv]});
    return `locked (${Object.keys(adv).filter(k => k.endsWith('Mode')).join(', ').replace(/Mode/g, '')})`;
  } catch (e) {
    return `auto (${e.message})`;
  }
}
