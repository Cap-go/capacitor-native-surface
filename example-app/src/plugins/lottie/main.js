import './style.css';
import '../../nav';

import { defineNativeLottieElement, NativeLottie } from '@capgo/capacitor-native-lottie';

defineNativeLottieElement();


const SAMPLE_SPINNING_STAR = JSON.stringify(
  {
    w: 320,
    h: 240,
    fr: 60,
    ip: 0,
    op: 120,
    layers: [
      {
        ty: 4,
        ip: 0,
        op: 120,
        ks: {
          p: { a: 0, k: [160, 120] },
          s: {
            a: 1,
            k: [
              { t: 0, s: [75, 75], e: [120, 120], o: { x: 0.2, y: 0 }, i: { x: 0.8, y: 1 } },
              { t: 60, s: [120, 120], e: [75, 75], o: { x: 0.2, y: 0 }, i: { x: 0.8, y: 1 } },
              { t: 120, s: [75, 75] },
            ],
          },
          r: {
            a: 1,
            k: [
              { t: 0, s: [0], e: [360] },
              { t: 120, s: [360] },
            ],
          },
        },
        shapes: [
          { ty: 'sr', sy: 1, pt: { k: 6 }, p: { k: [0, 0] }, or: { k: 72 }, ir: { k: 34 }, r: { k: 0 } },
          { ty: 'fl', c: { k: [0.22, 0.74, 0.97] }, o: { k: 92 } },
          { ty: 'st', c: { k: [0.98, 0.75, 0.14] }, o: { k: 100 }, w: { k: 6 }, lc: 2, lj: 2 },
        ],
      },
    ],
  },
  null,
  2,
);

const SAMPLE_MORPHING_BADGE = JSON.stringify(
  {
    w: 320,
    h: 240,
    fr: 60,
    ip: 0,
    op: 120,
    layers: [
      {
        ty: 4,
        ip: 0,
        op: 120,
        ks: {
          p: {
            a: 1,
            k: [
              { t: 0, s: [100, 120], e: [220, 120], o: { x: 0.4, y: 0 }, i: { x: 0.6, y: 1 } },
              { t: 60, s: [220, 120], e: [100, 120], o: { x: 0.4, y: 0 }, i: { x: 0.6, y: 1 } },
              { t: 120, s: [100, 120] },
            ],
          },
          r: {
            a: 1,
            k: [
              { t: 0, s: [-18], e: [18] },
              { t: 60, s: [18], e: [-18] },
              { t: 120, s: [-18] },
            ],
          },
        },
        shapes: [
          { ty: 'rc', p: { k: [0, 0] }, s: { k: [110, 110] }, r: { k: 28 } },
          { ty: 'fl', c: { k: [0.65, 0.55, 0.98] }, o: { k: 90 } },
          { ty: 'st', c: { k: [0.96, 0.45, 0.71] }, o: { k: 100 }, w: { k: 7 }, lc: 2, lj: 2 },
        ],
      },
      {
        ty: 4,
        ip: 0,
        op: 120,
        ks: {
          p: { a: 0, k: [160, 120] },
          s: {
            a: 1,
            k: [
              { t: 0, s: [90, 90], e: [130, 130] },
              { t: 60, s: [130, 130], e: [90, 90] },
              { t: 120, s: [90, 90] },
            ],
          },
        },
        shapes: [
          { ty: 'el', p: { k: [0, 0] }, s: { k: [130, 130] } },
          { ty: 'st', c: { k: [0.2, 0.83, 0.6] }, o: { k: 85 }, w: { k: 5 } },
        ],
      },
    ],
  },
  null,
  2,
);

const lottieEl = document.getElementById('lottie-element');
const telemetryBar = document.getElementById('telemetry-bar');
const output = document.getElementById('plugin-output');
const presetButtons = Array.from(document.querySelectorAll('.preset-btn'));
const alphaToggle = document.getElementById('alpha-toggle');
const loopToggle = document.getElementById('loop-toggle');
const seekSlider = document.getElementById('seek-slider');
const seekValue = document.getElementById('seek-value');
const speedSlider = document.getElementById('speed-slider');
const speedValue = document.getElementById('speed-value');
const jsonInput = document.getElementById('lottie-json-input');

let currentPreset = 'confetti-burst';
// JSON loaded with "Load Lottie JSON", or null while a preset plays.
let customJson = null;
jsonInput.value = SAMPLE_SPINNING_STAR;

const setOutput = (value) => {
  output.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
};

lottieEl.addEventListener('telemetry', (event) => {
  const stats = event.detail;
  telemetryBar.textContent = `${stats.fps} FPS · ${stats.width}×${stats.height} · alpha:${stats.stackedAlpha ? 'ON' : 'OFF'} · ${stats.rendererMode} · ${stats.codec}`;
});

lottieEl.addEventListener('surface-error', (event) => {
  setOutput(`Surface error: ${event.detail?.message ?? event.detail}`);
});

for (const btn of presetButtons) {
  btn.addEventListener('click', async () => {
    const preset = btn.dataset.preset;
    currentPreset = preset;
    customJson = null;
    for (const item of presetButtons) {
      item.classList.toggle('active', item === btn);
    }
    try {
      const surfaceId = lottieEl.surfaceId;
      if (surfaceId) {
        await NativeLottie.loadAnimation({
          surfaceId,
          preset,
          animationJson: '',
          loop: loopToggle.checked,
          speed: Number(speedSlider.value),
          autoplay: true,
        });
      }
      setOutput({ action: 'loadAnimation', preset, surfaceId });
    } catch (error) {
      setOutput(`Error: ${error?.message ?? error}`);
    }
  });
}

alphaToggle.addEventListener('change', () => {
  lottieEl.setAttribute('alpha', alphaToggle.checked ? 'true' : 'false');
  setOutput({ action: 'toggleAlpha', alpha: alphaToggle.checked });
});

loopToggle.addEventListener('change', async () => {
  const surfaceId = lottieEl.surfaceId;
  if (!surfaceId) return;
  await NativeLottie.loadAnimation({
    surfaceId,
    ...(customJson ? { animationJson: customJson } : { preset: currentPreset }),
    loop: loopToggle.checked,
    speed: Number(speedSlider.value),
    autoplay: true,
  });
  setOutput({ action: 'setLoop', loop: loopToggle.checked });
});

document.getElementById('btn-play').addEventListener('click', async () => {
  const surfaceId = lottieEl.surfaceId;
  if (!surfaceId) return;
  await NativeLottie.play({ surfaceId });
  setOutput({ action: 'play', surfaceId });
});

document.getElementById('btn-pause').addEventListener('click', async () => {
  const surfaceId = lottieEl.surfaceId;
  if (!surfaceId) return;
  await NativeLottie.pause({ surfaceId });
  setOutput({ action: 'pause', surfaceId });
});

document.getElementById('btn-burst').addEventListener('click', async () => {
  await lottieEl.triggerBurst(0.5, 0.5);
  setOutput({ action: 'triggerBurst', x: 0.5, y: 0.5 });
});

seekSlider.addEventListener('input', async () => {
  const progress = Number(seekSlider.value);
  seekValue.textContent = progress.toFixed(2);
  const surfaceId = lottieEl.surfaceId;
  if (!surfaceId) return;
  await NativeLottie.pause({ surfaceId });
  await NativeLottie.seek({ surfaceId, progress });
});

speedSlider.addEventListener('input', async () => {
  const speed = Number(speedSlider.value);
  speedValue.textContent = `${speed.toFixed(2)}x`;
  const surfaceId = lottieEl.surfaceId;
  if (!surfaceId) return;
  await NativeLottie.setSpeed({ surfaceId, speed });
});

document.getElementById('sample-star').addEventListener('click', () => {
  jsonInput.value = SAMPLE_SPINNING_STAR;
});

document.getElementById('sample-badge').addEventListener('click', () => {
  jsonInput.value = SAMPLE_MORPHING_BADGE;
});

document.getElementById('load-json').addEventListener('click', async () => {
  const surfaceId = lottieEl.surfaceId;
  if (!surfaceId) return;
  try {
    JSON.parse(jsonInput.value);
    await NativeLottie.loadAnimation({
      surfaceId,
      animationJson: jsonInput.value,
      loop: loopToggle.checked,
      speed: Number(speedSlider.value),
      autoplay: true,
    });
    customJson = jsonInput.value;
    setOutput({ action: 'loadAnimationJson', bytes: jsonInput.value.length, surfaceId });
  } catch (error) {
    setOutput(`Invalid JSON: ${error?.message ?? error}`);
  }
});

document.getElementById('clear-json').addEventListener('click', async () => {
  const surfaceId = lottieEl.surfaceId;
  if (!surfaceId) return;
  await NativeLottie.loadAnimation({
    surfaceId,
    preset: currentPreset,
    animationJson: '',
    loop: loopToggle.checked,
    speed: Number(speedSlider.value),
    autoplay: true,
  });
  customJson = null;
  setOutput({ action: 'restorePreset', preset: currentPreset });
});

document.getElementById('get-version').addEventListener('click', async () => {
  try {
    const result = await NativeLottie.getPluginVersion();
    setOutput(result);
  } catch (error) {
    setOutput(`Error: ${error?.message ?? error}`);
  }
});
