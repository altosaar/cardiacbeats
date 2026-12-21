"""Golden vectors for the ME-rPPG path (test/fixtures/golden_merppg.json).

- area: a patch of test/fixtures/video/portrait.jpg (CC0), and cv2.resize to 36x36 with INTER_AREA of the patch
  as float32 in [0, 1], as ME-rPPG's main.py crops the face (roi.js areaResize must match it).
- frames: 120 36x36 crops (uint8, base64), that resize with its colour modulated at 72 BPM, and ME-rPPG's output
  for them from ONNX Runtime (CPU), once at a fixed dt of 1/30 s and once at jittered dts.

Usage: uv run --no-project --with onnxruntime --with numpy --with opencv-python-headless \
         python tools/golden-merppg.py
"""
import base64, json, os
import cv2
import numpy as np
import onnxruntime as ort

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
MODEL = os.path.join(ROOT, 'models', 'merppg')
N, FS, BPM = 120, 30, 72
X0, Y0, W, H = 229, 101, 181, 223          # forehead to chin; odd sizes so the area weights are fractional


def load_state():
    layout = json.load(open(os.path.join(MODEL, 'state-layout.json')))
    flat, out, at = np.fromfile(os.path.join(MODEL, 'state.bin'), dtype='<f4'), {}, 0
    for t in layout:
        n = int(np.prod(t['shape']))
        out[t['name']] = flat[at:at + n].reshape(t['shape'])
        at += n
    assert at == len(flat)
    return out


def run(sess, frames, dts):
    state, out = load_state(), []
    for x, dt in zip(frames, dts):
        r = sess.run(None, {'arg_0.1': x[None, None], 'onnx::Mul_37': np.array([dt], np.float32), **state})
        out.append(float(r[0].ravel()[0]))
        state = dict(zip(state, r[1:]))
    return out


img = cv2.imread(os.path.join(ROOT, 'test', 'fixtures', 'video', 'portrait.jpg'))[:, :, ::-1]   # RGB
patch = np.ascontiguousarray(img[Y0:Y0 + H, X0:X0 + W])
area = cv2.resize(patch.astype(np.float32) / 255, (36, 36), interpolation=cv2.INTER_AREA)

t = np.arange(N) / FS
gain = 1 + 0.03 * np.sin(2 * np.pi * BPM / 60 * t)[:, None, None, None] * np.array([0.4, 1, 0.2])
frames_u8 = np.clip(np.round(area[None] * gain * 255), 0, 255).astype(np.uint8)
frames = frames_u8.astype(np.float32) / 255
dts = (1 / FS + 0.004 * np.sin(np.arange(N) * 1.7)).astype(np.float32)

so = ort.SessionOptions()
so.intra_op_num_threads = 1
sess = ort.InferenceSession(os.path.join(MODEL, 'model.onnx'), so, providers=['CPUExecutionProvider'])
golden = {
    'description': __doc__.strip().split('\n\n')[0] + ' See tools/golden-merppg.py.',
    'patch': {'x': X0, 'y': Y0, 'w': W, 'h': H, 'rgb': base64.b64encode(patch.tobytes()).decode()},
    'area': area.ravel().tolist(),
    'frames': base64.b64encode(frames_u8.tobytes()).decode(),
    'bpm': BPM,
    'dts': dts.tolist(),
    'out_fixed_dt': run(sess, frames, np.full(N, 1 / FS, np.float32)),
    'out_jittered_dt': run(sess, frames, dts),
    'onnxruntime': ort.__version__,
}
path = os.path.join(ROOT, 'test', 'fixtures', 'golden_merppg.json')
json.dump(golden, open(path, 'w'))
print(path, os.path.getsize(path), 'bytes; first outputs', np.round(golden['out_fixed_dt'][:4], 5))
