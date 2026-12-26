// Which camera: the one in use by name, a menu when there are more, the
// choice remembered. A switch puts the new stream into the same <video>,
// so its one frame clock goes on.
//
// SPDX-License-Identifier: GPL-3.0-only

const KEY = 'heartstrings.camera', LOCK_AFTER_MS = 1500;
const remembered = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
const remember = c => { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* a private window */ } };

// Exposure and white balance held as they are, where the camera allows it:
// their steps look like a pulse. (As the root's src/main.js)
async function lock(track) {
  const caps = track.getCapabilities?.() ?? {}, set = track.getSettings(), adv = {};
  if (caps.exposureMode?.includes('manual') && set.exposureTime) Object.assign(adv, {exposureMode: 'manual', exposureTime: set.exposureTime});
  if (caps.whiteBalanceMode?.includes('manual') && set.colorTemperature) Object.assign(adv, {whiteBalanceMode: 'manual', colorTemperature: set.colorTemperature});
  if (Object.keys(adv).length) await track.applyConstraints({advanced: [adv]}).catch(() => {});
}

export class Camera {
  // name: the element for one camera's name; menu: the <select>. onLost(error)
  constructor(video, name, menu, onLost) {
    Object.assign(this, {video, name, menu, onLost, stream: null, id: null, turn: 0});
    menu.addEventListener('change', () => this.open(menu.value).then(() => remember({id: this.id, label: this.label}), e => { onLost(e); this.list(); }));
    navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (this.stream) this.list(); });
  }

  // The one used last, if it is still there
  start() { return this.open(remembered()?.id ?? null, false); }

  async open(id, exact = true) {
    const turn = ++this.turn;
    const stream = await navigator.mediaDevices.getUserMedia({audio: false, video: {width: {ideal: 640}, height: {ideal: 480}, frameRate: {ideal: 30},
      ...id ? {deviceId: exact ? {exact: id} : {ideal: id}} : {facingMode: 'user'}}});
    const track = stream.getVideoTracks()[0];
    if (turn !== this.turn) { track.stop(); return; }        // another was chosen meanwhile
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = stream;
    this.id = track.getSettings().deviceId ?? id;
    this.label = track.label;
    track.addEventListener('ended', () => { if (this.stream === stream) this.onLost(new Error('The camera stopped.')); });
    this.video.srcObject = stream;
    await this.video.play();
    setTimeout(() => { if (this.stream === stream) lock(track); }, LOCK_AFTER_MS);
    await this.list();
  }

  async list() {
    const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    const named = (d, i) => d.label || `Camera ${i + 1}`;
    this.menu.replaceChildren(...all.map((d, i) => Object.assign(document.createElement('option'), {value: d.deviceId, textContent: named(d, i)})));
    this.menu.value = this.id;
    this.menu.hidden = all.length < 2;
    this.name.hidden = all.length >= 2;
    this.name.textContent = this.label || 'Camera';
  }
}
