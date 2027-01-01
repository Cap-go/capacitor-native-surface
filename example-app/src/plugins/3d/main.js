import './style.css';
import '../../nav';

import { defineNative3DElement, Native3D } from '@capgo/capacitor-native-3d';

defineNative3DElement();

const viewer = document.getElementById('viewer');
const telemetryPill = document.getElementById('telemetry-pill');
const output = document.getElementById('plugin-output');

const modelButtons = Array.from(document.querySelectorAll('.model-btn'));
const colorSwatches = Array.from(document.querySelectorAll('.swatch'));
const metalnessSlider = document.getElementById('metalness-slider');
const metalnessVal = document.getElementById('metalness-val');
const roughnessSlider = document.getElementById('roughness-slider');
const roughnessVal = document.getElementById('roughness-val');
const alphaToggle = document.getElementById('alpha-toggle');
const autoRotateToggle = document.getElementById('autorotate-toggle');

const resetCameraBtn = document.getElementById('reset-camera-btn');
const listModelsBtn = document.getElementById('list-models-btn');
const getVersionBtn = document.getElementById('get-version-btn');
const openModalBtn = document.getElementById('open-modal-btn');
const closeModalBtn = document.getElementById('close-modal-btn');
const htmlModal = document.getElementById('html-modal');

let activeColor = '#38bdf8';

const setOutput = (value) => {
  output.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
};


viewer.addEventListener('telemetry', (event) => {
  const stats = event.detail;
  telemetryPill.textContent = `${stats.fps} FPS · ${stats.width}×${stats.height} · ${stats.codec}`;
});

viewer.addEventListener('surface-error', (event) => {
  setOutput(`Surface error: ${event.detail?.message ?? event.detail}`);
});

const applyMaterial = async () => {
  const metalness = Number(metalnessSlider.value);
  const roughness = Number(roughnessSlider.value);
  metalnessVal.textContent = metalness.toFixed(2);
  roughnessVal.textContent = roughness.toFixed(2);
  try {
    await viewer.setMaterial({ metalness, roughness, colorHex: activeColor });
  } catch (error) {
    setOutput(`Error: ${error?.message ?? error}`);
  }
};

modelButtons.forEach((btn) => {
  btn.addEventListener('click', async () => {
    const builtIn = btn.dataset.model;
    modelButtons.forEach((item) => item.classList.toggle('active', item === btn));
    try {
      await viewer.loadModel({ builtIn, autoRotate: autoRotateToggle.checked });
      setOutput({ action: 'loadModel', builtIn, surfaceId: viewer.surfaceId });
    } catch (error) {
      setOutput(`Error: ${error?.message ?? error}`);
    }
  });
});

colorSwatches.forEach((swatch) => {
  swatch.addEventListener('click', async () => {
    activeColor = swatch.dataset.color || '#38bdf8';
    colorSwatches.forEach((item) => item.classList.toggle('active', item === swatch));
    await applyMaterial();
  });
});

metalnessSlider.addEventListener('input', () => {
  void applyMaterial();
});

roughnessSlider.addEventListener('input', () => {
  void applyMaterial();
});

alphaToggle.addEventListener('change', () => {
  viewer.setAttribute('alpha', alphaToggle.checked ? 'true' : 'false');
  setOutput({ action: 'toggleAlpha', alpha: alphaToggle.checked });
});

autoRotateToggle.addEventListener('change', async () => {
  try {
    await viewer.loadModel({ autoRotate: autoRotateToggle.checked });
    setOutput({ action: 'setAutoRotate', autoRotate: autoRotateToggle.checked });
  } catch (error) {
    setOutput(`Error: ${error?.message ?? error}`);
  }
});

resetCameraBtn.addEventListener('click', async () => {
  try {
    await viewer.setCamera({ yaw: 0.45, pitch: 0.28, distance: 3.8 });
    setOutput({ action: 'setCamera', yaw: 0.45, pitch: 0.28, distance: 3.8 });
  } catch (error) {
    setOutput(`Error: ${error?.message ?? error}`);
  }
});

listModelsBtn.addEventListener('click', async () => {
  try {
    const result = await Native3D.listModels();
    setOutput(result);
  } catch (error) {
    setOutput(`Error: ${error?.message ?? error}`);
  }
});

getVersionBtn.addEventListener('click', async () => {
  try {
    const result = await Native3D.getPluginVersion();
    setOutput(result);
  } catch (error) {
    setOutput(`Error: ${error?.message ?? error}`);
  }
});

// The modal stays inside the stage to show DOM stacking over the canvas, so it keeps focus itself.
function closeModal() {
  htmlModal.hidden = true;
  openModalBtn.focus();
}

openModalBtn.addEventListener('click', () => {
  htmlModal.hidden = false;
  closeModalBtn.focus();
});

closeModalBtn.addEventListener('click', closeModal);

htmlModal.addEventListener('click', (event) => {
  if (event.target === htmlModal) closeModal();
});

// Close Modal is the only control in the modal: Tab stays on it, Escape closes.
htmlModal.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeModal();
  else if (event.key === 'Tab') event.preventDefault();
});
