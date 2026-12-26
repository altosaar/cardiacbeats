// The camera: which one, remembered; opened, switched, and its exposure
// held still, since the camera's own corrections look like a pulse.
//
// SPDX-License-Identifier: GPL-3.0-only

const KEY = 'heartsling.camera';
const SETTLE_MS = 1500;            // auto-exposure settles before it is locked
const WANT = {width: {ideal: 1280}, height: {ideal: 720}, frameRate: {ideal: 30}};
const recall = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
const remember = c => { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* blocked */ } };

export class Camera {
  // onChange(): the list or the camera in use has changed; onLost(why)
  constructor(video, {onChange, onLost}) {
    Object.assign(this, {video, onChange, onLost, stream: null, list: [], id: null, exposure: '–', switches: 0});
    navigator.mediaDevices?.addEventListener?.('devicechange', () => this.stream && this.refresh());
  }

  get label() { return this.list.find(c => c.id === this.id)?.label ?? this.stream?.getVideoTracks()[0]?.label ?? ''; }

  // The one remembered, or the browser's own choice. A device's id may
  // change; its name then finds it again
  async open() {
    const kept = recall();
    if (kept) { try { await this.#use({deviceId: {exact: kept.id}}); } catch { /* unplugged, or another id */ } }
    if (!this.stream) await this.#use({facingMode: 'user'});
    await this.refresh();
    const same = kept && this.id !== kept.id && this.list.find(c => c.label === kept.label);
    if (same) await this.choose(same.id);
  }

  // Chosen by the person: switched at once, and remembered. If it will not
  // open, the one before comes back
  async choose(id) {
    const before = this.id;
    try {
      await this.#use({deviceId: {exact: id}});
      remember({id, label: this.label});
    } catch (e) {
      if (before && before !== id) await this.#use({deviceId: {exact: before}}).catch(() => this.onLost('The camera stopped'));
      this.onChange();
      throw e;
    }
    this.onChange();
  }

  async refresh() {
    const all = await navigator.mediaDevices.enumerateDevices();
    this.list = all.filter(d => d.kind === 'videoinput').map((d, i) => ({id: d.deviceId, label: d.label || `Camera ${i + 1}`}));
    this.onChange();
  }

  async #use(which) {
    // Some cameras open only once: the old one goes first
    this.#stop();
    const mine = ++this.switches, stream = await navigator.mediaDevices.getUserMedia({audio: false, video: {...WANT, ...which}});
    if (mine !== this.switches) { stream.getTracks().forEach(t => t.stop()); return; }
    this.stream = stream;
    const track = stream.getVideoTracks()[0];
    this.id = track.getSettings().deviceId ?? which.deviceId?.exact ?? null;
    track.addEventListener('ended', () => { if (this.stream === stream) this.onLost('The camera stopped'); });
    this.video.srcObject = stream;
    await this.video.play();
    this.exposure = 'automatic';
    setTimeout(async () => { if (this.stream === stream) this.exposure = await lock(track); }, SETTLE_MS);
  }

  #stop() {
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
  }
}

// As the root page does
async function lock(track) {
  const caps = track.getCapabilities?.() ?? {}, set = track.getSettings(), adv = {};
  if (caps.exposureMode?.includes('manual') && set.exposureTime) Object.assign(adv, {exposureMode: 'manual', exposureTime: set.exposureTime});
  if (caps.whiteBalanceMode?.includes('manual') && set.colorTemperature) Object.assign(adv, {whiteBalanceMode: 'manual', colorTemperature: set.colorTemperature});
  if (!Object.keys(adv).length) return 'automatic (this camera cannot lock it)';
  try { await track.applyConstraints({advanced: [adv]}); return 'locked'; } catch (e) { return `automatic (${e.message})`; }
}
