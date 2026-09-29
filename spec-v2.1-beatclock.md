## v2.1: continuous beat clock

Sep 29, 2026 · addendum to the v2 spec; the ledger rows go at the end of the Experiment protocol table

### Problem

`beat` fires only when the peak picker confirms a peak *and* the spectral rate has SNR ≥ 3 dB, so during any SNR dip (motion, lighting, a turned head) the adapter hears nothing, and the click comes back 250 ms late when the signal returns. On the synthetic fixtures SNR is high the whole time, so the fixtures never showed this; on a real face the reliable fraction is what decides how the music feels. Two things are missing: a clock that keeps ticking at the last known rate through the gaps and re-locks when beats return, and a way for the musician to trim the sound onto the felt pulse.

**Goal.** A `tick` stream that never stops once a rate is known: within 40 ms sd of the true beat while measurements flow, coasting at the last rate through a dropout with a stated uncertainty, re-locked within two reliable beats, and shifted as a whole by one user-set offset. Everything is measured on screen, and the four candidate clocks are switchable live so the choice is made by ear and by the numbers, not in advance.

### Options

All four live in one module, `beatclock.js` (attached, 343 lines with comments, pure, no DOM, no timers), behind `?clock=raw|hold|ema|kalman`. They share one state (phase φ in beats, rate f in Hz), so switching keeps the beat going. The Kalman filter is the general form; the other two clocks are the same loop with the gains frozen.

| Clock | Rate from | Phase from | In a dropout | On return | Extra code | Keep if |
| --- | --- | --- | --- | --- | --- | --- |
| `raw` | none | none | silence | first confirmed reliable peak, 1–15 ms late | 0 | reference only |
| `hold` | last reliable IBI (gain 1) | snaps to each reliable peak (gain 1) | coasts at the last IBI | phase jumps, rate jumps | 20 lines | never; the noisiest of the three |
| `ema` | IBI, gain α = 0.3 per beat; spectral, 0.15 per s when no beats | peak time, gain β = 0.5 | coasts at the smoothed rate; the displayed width is empirical scatter and does not grow | slides over ~3 beats | 30 lines | it beats `kalman` by ≥ 5 ms sd on the tier-1 traces and the tier-2 videos |
| `kalman` | 2-state filter on (φ, f) with covariance P; peak times and the spectral rate are two measurement types | same filter | coasts; σ grows as √t so the belief widens on screen | first reliable peak gets a gain near 1, second one fixes the rate | 90 lines | default, unless `ema` wins above |

**Considered and folded in or rejected.**

- *Median of the last N IBIs* for robustness: folded in as the outlier gate all three clocks share (reject a beat whose IBI is more than 25 % off the current rate or whose phase is more than 3 σ off; accept anyway after three rejections in a row so the clock cannot get stuck).
- *Spectral-only clock* (free-run at `bpm`, ignore beats): rejected as the primary source. The spectral rate averages a 6 s window, so it lags a change by ~3 s; it stays as a measurement for initialisation and for coasting, fused at most once a second and only when no beat was accepted in the last 2 s.
- *Tone.Transport as the oscillator*: rejected. `Transport.bpm` holds a rate but has no phase nudge short of setting `position`, so the clock stays in the engine and the adapter schedules ticks at absolute audio times.
- *Fuse unreliable beats with a large σ* (80 ms): kept as a knob, off by default. In the simulation unreliable beats are still accurate, which flatters it; on the real detector an unreliable span may be false peaks. Decide on the tier-3 recordings.

### Model

State x = [φ, f], covariance P, time in seconds, every timestamp `performance.now()`. Prediction over Δt: φ ← φ + f Δt; P ← F P Fᵀ + Q with F = [[1, Δt], [0, 1]] and Q = q·[[Δt³/3, Δt²/2], [Δt²/2, Δt]] + [[q_φ Δt, 0], [0, 0]], where q = (2 BPM/√s / 60)² is a random walk in rate (σ after T s of silence is 2·√T BPM) and q_φ = (0.030 s · f)²·f is beat-to-beat jitter not explained by the rate (30 ms).

Two measurements, each a scalar Kalman update with the Joseph form for P:

- **Peak at t_p** with timing sd σ_t = 10 + 50·(1 − confidence) ms: the phase at the peak must be an integer, so z = round(φ̂(t_p)), H = [1, −Δ] with Δ = t_now − t_p (the peak is Δ in the past), R = (σ_t f)².
- **Spectral rate** z = bpm/60, H = [0, 1], R = (σ_bpm/60)² with σ_bpm = max(1.5, 3·10^(−(SNR−3)/20)) BPM; fused at most once a second and only when no beat was accepted in the last 2 s.

Initialisation: f from the first reliable spectral rate (or the first valid IBI), P = diag(1, σ_bpm²): the phase is unknown, so the first accepted peak sets it outright. Gate: reject when y²/S > 9, accept unconditionally after three rejections. Ticks: at every frame, the next integer phase is n = ⌊φ⌋ + 1 (never a beat index already played, never within 250 ms of the last tick); its time t_n = t_now + (n − φ)/f is committed as a `tick` once it is within `lookaheadMs` (350 ms) so the adapter can schedule it ahead, which is what makes a negative Track Delay possible.

`ema` is this loop with fixed gains (β = 0.5 on the phase innovation, α = 0.3 on 1/IBI) and no P; `hold` is α = β = 1. Their displayed σ is the sample sd of the last 8 accepted measurements, which is why it goes stale in a dropout while the Kalman σ grows.

### Simulated results, not the harness

`sim.js` emits `beat` and `bpm` events like the engine (30 fps, detector timing sd 12 ms, 40 ms detection lag, spectral rate = the 6 s window mean, `reliable` from a two-state signal-quality process, `beat.reliable` tied to spectral reliability as in the engine). 300 s per cell, seed 7, ticks committed 350 ms ahead. Numbers are the sd of tick time minus nearest true beat, for ticks in reliable spans; "coast > 150 ms" is the share of ticks in unreliable spans more than 150 ms off.

| True rate | `raw` | `hold` | `ema` | `kalman` |
| --- | --- | --- | --- | --- |
| Steady 72 BPM | 12 ms | 26 | 10 | 15 |
| RSA ± 2.5 BPM at 0.25 Hz | 11 | 33 | 24 | 28 |
| Drift ± 6 BPM over 40 s | 12 | 27 | 43 | 23 |
| Drift + RSA | 12 | 37 | 47 | 34 |
| Drift + RSA, signal reliable 60 % of the time | 12, but only 64 % of beats get a tick, gaps up to 24 beats | 37; 84 % covered; coast > 150 ms 41 % | 60; 83 %; 38 % | 35; 84 %; 43 % |

Read across a row and the story is the one the Kalman literature predicts: fixed gains are tuned for one regime (`ema` wins at a steady rate and loses under drift), the Kalman gains follow the covariance and stay within a few ms of the best fixed gain everywhere. The coasting error is set by how far the true rate drifts during the gap (± 6 BPM over 40 s here is deliberately unkind), not by the filter; the visible σ is what tells the musician how far to trust it. Re-lock after the forced 12 s dropout in `test-beatclock.mjs`, counted in reliable ticks until the error is under 50 ms: `kalman` is back by its second tick on both seeds tried, `hold` by its second and fourth, `ema` by its sixth and second. Step of + 20 BPM at a steady rate: `hold` within 3 BPM in 2.5 s but scattering ± 10 BPM; `ema` and `kalman` in 3.5 s, smooth. The prototype page runs this same simulation with audio so the four can be compared by ear before anything touches the engine.

### Engine contract

New event `tick`, dispatched from the per-frame callback after `beat` and `bpm`, at most `lookaheadMs` before its time:

```js
// d = { n, tTick, tPlay, bpm, sigmaBpm, sigmaPhaseMs, locked, source }
//   n            beat index, strictly increasing; use it to dedupe
//   tTick        predicted (or, in raw, detected) beat time, performance.now() ms
//   tPlay        tTick + trackDelayMs: schedule audio here
//   sigmaPhaseMs 1σ of the tick time; `locked` = σφ ≤ 100 ms and a measurement within 3 s
//   source       'predicted' | 'measured' (raw)
hr.addEventListener('tick', ({ detail: d }) => kick.triggerAttackRelease('C1', '16n', hr.toAudioTime(d.tPlay)));
hr.setFlags({ clock: 'kalman', trackDelayMs: -120 });   // hot-swap; state and phase are kept
```

Rules: `tick` is never emitted twice within 250 ms or for a beat index already emitted; a correction that moves an already committed tick is not re-emitted (the next tick is right); a `tPlay` already in the past is clamped to now by the adapter and counted in `tick_late_count`; `beat`, `bpm` and `face` are unchanged. The Tone adapter gains one listener and one line for the clamp; `tNextPredicted` on `beat` stays for hosts that want the raw path.

Wiring: `cardiacbeats.js` owns a `createBeatClock()` from `beatclock.js`, calls `clock.onBeat(d)` for every `beat` detail (reliable or not; the clock decides), `clock.onRate(d)` for every `bpm` detail, then `clock.advance(tNow)` once per frame and dispatches each returned tick; `setFlags({ clock })` → `clock.setMode`, `setFlags({ trackDelayMs })` → `clock.setTrackDelay`. `beats.js` is untouched.

### Track Delay

The control is **Track Delay**, in milliseconds, negative meaning early. That is Ableton Live's name for exactly this per-track control: an output delay or pre-delay in ms to compensate for human, acoustic and hardware delays; Ableton's *Driver Error Compensation* is the related calibration for the audio interface's own latency, and Logic and Pro Tools call the automatic form *Plug-in Delay Compensation*. Here it is one offset applied to every `tPlay`, so the musician can put the sound on the pulse they feel at the wrist or chest (pulse transit time and audio output latency both differ per person and setup, so no fixed correction is right).

Range −300 … +300 ms in 1 ms steps (the lower bound is `lookaheadMs` − 50, since a tick cannot be played before it is committed); a range input with `−1`, `0`, `+1` buttons and keyboard arrows; the value is a flag (`?trackdelay=-120`), is echoed in the header strip beside the other flags, and is remembered per browser in `localStorage` (a convenience, wrapped in try/catch, never relied on). The metrics row `track_delay_ms` reports it so a screenshot of the panel carries the setting.

### Panel zone 9: BEAT CLOCK

Same style rules as the rest of the panel (two font sizes, 2 px borders, `--fg`/`--bg` only, boxes share edges), plain DOM plus three more `<canvas>` elements in the shared `requestAnimationFrame` loop, text at 4 Hz; the panel's `render_ms` budget of 1 ms now covers six canvases. Zone 9 sits between the latency strip (7) and the event log (8).

1. **Tab strip** `RAW | HOLD | EMA | KALMAN`, the active one inverted; one small line under it saying what the active clock does. Switching calls `setFlags({ clock })` and logs it.
2. **Status line**, small caps: `LOCKED · σ 1.6 BPM · φ ±23 MS · LAST MEASUREMENT 0.4 S AGO · TICKS 82/MIN · COVERED 84 %`, where `COVERED` is the share of detected reliable peaks in the last 60 s that had a tick within 150 ms. States: `FREE` (no rate yet), `COASTING`, `LOCKED`; `raw` shows `MEASURED` / `SILENT`.
3. **Belief canvas**: p(BPM) over a fixed 100 BPM window that shifts in 20 BPM steps to keep the mean inside it. The posterior as a 2 px line, the pre-update prior as a 1 px dashed line for 500 ms after each accepted measurement, and the measurement itself as a 2 px tick at its value (a spectral rate also gets a ± σ bracket, labelled `SPECTRAL`; an IBI is labelled `IBI`). This is the textbook Kalman picture: the dashed curve is what the clock believed, the tick is what arrived, the solid curve is the compromise, and the width is how much the next measurement will move it.
4. **Tracking canvas**: the last 60 s of μ as a 2 px line with μ ± σ as 1 px dashed lines, accepted measurements as 4 px squares (spectral) and 2 px squares (IBI), and a 3 px bar along the baseline wherever `reliable` was false. In `kalman` the band visibly opens during each bar and closes on the first measurement after it; in `ema` and `hold` it does not, which is the argument for the Kalman in one picture.
5. **Phase strip**: 6 s, `NOW` at 78 % of the width so committed future ticks are visible; three rows of ticks: `TRUE` (fixtures and the prototype only; hidden on a live camera), `DETECTED` (full height when reliable, short when not), `PLAYED` (2 px, at `tPlay`), with a ± σφ bracket under the next tick. The Track Delay slider moves the `PLAYED` row against the others while you drag it.
6. **Controls**: the Track Delay slider with `−1 / 0 / +1`; a checkbox `ALSO USE UNRELIABLE BEATS (σ 80 MS)`. In the embedded engine (`panel: false`) none of this exists and the clock costs one `advance()` per frame.

The prototype (`proto/index.html`, self-contained) is this zone on top of `sim.js` with a low click on `tPlay` and a soft high click on the simulated true beat, so the slider can be tuned by ear: drag until the two clicks coincide. It adds `DROPOUT 8 S`, `STEP +20` and a signal-quality slider to exercise the clocks.

### Metrics

All p95 unless stated, 150-sample ring buffers like the others, asserted in the harness where a truth exists.

| Metric | Definition | Desktop / phone budget |
| --- | --- | --- |
| `tick_hz` | `tick` events per minute ÷ 60, over the last 60 s | within 2 % of the spectral rate once `LOCKED` |
| `tick_cover` | share of detected reliable peaks with a tick within 150 ms | ≥ 95 % |
| `tick_err_ms` | `tTick` − nearest detected reliable peak (fixtures: nearest true beat), sd over the last 30 | ≤ 40 sd while `LOCKED`; report while `COASTING` |
| `tick_pred_ms` | `tTick` − time the tick was emitted (how far ahead it was committed) | ≥ 200 |
| `coast_s` | time since the last accepted measurement | report; `LOCKED` requires ≤ 3 |
| `relock_beats` | reliable peaks after a dropout until `tick_err_ms` ≤ 50 | ≤ 2 |
| `sigma_bpm`, `sigma_phase_ms` | the clock's own 1σ | report; `sigma_phase_ms` ≤ 100 while `LOCKED` |
| `reliable_frac` | share of the last 60 s with `reliable = true` | report; this is the number that explains the old symptom |
| `track_delay_ms`, `tick_late_count` | the setting; ticks whose `tPlay` had passed when scheduled | report; late = 0 for `clock ≠ raw` |
| `clock_ms` | `onBeat` + `onRate` + `advance` per frame | ≤ 0.05 / 0.15 |

### Fixtures

Tier 1 gains a `reliable` flag on every trace and four traces built from the existing generator: `dropout_50` (reliable spans of mean 8 s alternating with unreliable spans of mean 5 s, seeded), `dropout_burst` (reliable, then 12 s unreliable, then reliable, three times), `step_72_96_dropout` (the rate steps during an unreliable span), `irregular_ibi` (already exists; now also asserts the clock). Ground truth is the analytic beat phase. Assertions per clock: ticks per minute within 2 % of the true rate over every reliable span and every unreliable span shorter than 15 s; `tick_err_ms` sd ≤ 40 in reliable spans after the first two beats; `relock_beats` ≤ 2 after every unreliable span; no two ticks within 250 ms; `raw` is asserted only to reproduce v2 (`tick_cover` = share of reliable time). Tier 2 gains a `flicker` variant of `strong`: the skin modulation amplitude drops to zero for 8 s twice, which makes the real detector and SNR produce the dropout rather than a flag; assertions as above with the true beats from the phase. Determinism rules hold: the clock is a pure function of the event stream, so browsers must agree to 1e-9 as before.

### Flags and ledger

`?clock=raw|hold|ema|kalman` (default `raw` until A13 is kept, then the winner), `?trackdelay=<ms>`, `?unreliable=1` for the σ 80 ms knob. Order: A13, then A15 so the human can see the belief while judging A13 on the phone, then A14 (trivial once A13 emits ticks ahead of time). A13 changes no existing output, so `beat`, `bpm` and the goldens are untouched; it adds one event.

| # | Approach | Date | Chrome (before → after) | Firefox (before → after) | Phone | Fixtures | Decision | Initials |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A13 | Beat clock (`beatclock.js`; `hold`, `ema`, `kalman` behind `?clock=`) | | `tick_cover` on `flicker`; `tick_err_ms` sd per clock; `relock_beats`; `clock_ms` | same | SELFTEST + by ear, 60 s per clock | tier-1 `dropout_*`, tier-2 `flicker` | Keep the clock with the lowest `tick_err_ms` on the tier-2 videos and tier-3 recordings that meets every assertion; expected `kalman`. Discard `hold` whatever happens; keep `ema` as a flag only if it wins somewhere | |
| A14 | Track Delay | | `tick_late_count` = 0 at −300 ms; slider drag redraws the `PLAYED` row within one frame | same | by ear: a clip alignment with a pulse oximeter beep | none (a fixed offset) | Keep if the offset survives reload and `tick_late_count` stays 0 across the range | |
| A15 | Belief panel (zone 9) | | `render_ms` with six canvases | same | phone: canvases legible at 400 px, `render_ms` under the phone budget | none | Keep if `render_ms` stays under 1 ms desktop / 3 ms phone | |

**Open question for the human.** The Track Delay a person needs is roughly camera latency (30–70 ms) minus pulse transit time to the wrist (50–100 ms) plus audio output latency, so the useful range is small and personal; if the first session shows everyone within ± 100 ms, narrow the slider and add a `CALIBRATE` button that sets it from the mean `tick_err_ms` against a tapped reference.
