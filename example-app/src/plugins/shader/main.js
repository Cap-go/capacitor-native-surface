import './style.css';
import { isLeaving, onLeave } from '../../nav';

import { Capacitor } from '@capacitor/core';
import { NativeShader, NativeShaderSurface } from '@capgo/capacitor-native-shader';

const output = document.getElementById('plugin-output');
const mFps = document.getElementById('m-fps');
const mEnc = document.getElementById('m-enc');
const mDec = document.getElementById('m-dec');
const mBps = document.getElementById('m-bps');
const mPreset = document.getElementById('m-preset');
const mMode = document.getElementById('m-mode');

const presetButtons = Array.from(document.querySelectorAll('#preset-buttons button'));
const btnAlpha = document.getElementById('btn-alpha');
const btnCompile = document.getElementById('btn-compile');
const btnVersion = document.getElementById('btn-version');
const sliderSpeed = document.getElementById('slider-speed');
const sliderIntensity = document.getElementById('slider-intensity');
const valSpeed = document.getElementById('val-speed');
const valIntensity = document.getElementById('val-intensity');
const inputTint = document.getElementById('input-tint');
const btnTintApply = document.getElementById('btn-tint-apply');
const btnTintClear = document.getElementById('btn-tint-clear');
const btnModal = document.getElementById('btn-modal');
const btnCloseModal = document.getElementById('btn-close-modal');
const modalBackdrop = document.getElementById('modal-backdrop');

let activePreset = 'liquid-glass';
let stackedAlpha = true;
let speed = 1.0;
let intensity = 1.0;
let tintHex = '';
let surface = null;

const setOutput = (value) => {
  output.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
};

if (!Capacitor.isNativePlatform()) {
  document.getElementById('subtitle').textContent = 'Capacitor 9 · Browser Preview · Interactive WebGL2 Shaders';
}

function updateTelemetry(stats) {
  mFps.textContent = `${stats.fps}`;
  mEnc.textContent = `${stats.nativeEncodeMs.toFixed(2)} ms`;
  mDec.textContent = `${stats.webDecodeMs.toFixed(2)} ms`;
  mBps.textContent = `${stats.bitrateMbps.toFixed(1)} Mbps`;
  mMode.textContent = stats.rendererMode === 'web-fallback' ? stats.codec : stats.rendererMode;
}

let restarting = Promise.resolve();

// Serialized so a restart never overlaps another one or the leave cleanup.
function restartSurface() {
  const run = restarting.then(replaceSurface);
  restarting = run.catch(() => undefined);
  return run;
}

async function replaceSurface() {
  if (surface) {
    await surface.stop();
    surface = null;
  }
  if (isLeaving()) return;

  const currentCanvas = document.getElementById('shader-canvas');
  const freshCanvas = currentCanvas.cloneNode(false);
  currentCanvas.replaceWith(freshCanvas);

  surface = new NativeShaderSurface(freshCanvas, {
    surfaceId: 'demo_shader_surface',
    preset: activePreset,
    alpha: stackedAlpha,
    speed,
    intensity,
    tintHex: tintHex || undefined,
    fps: 60,
    onTelemetry: updateTelemetry,
    onError: (err) => {
      setOutput(`Surface error: ${err.message}`);
    },
  });

  try {
    await surface.start();
    mPreset.textContent = activePreset;
  } catch (error) {
    setOutput(`Failed to start surface: ${error?.message ?? error}`);
  }
}

for (const btn of presetButtons) {
  btn.addEventListener('click', async () => {
    activePreset = btn.dataset.preset;
    for (const other of presetButtons) {
      other.classList.toggle('active', other === btn);
    }
    mPreset.textContent = activePreset;
    if (surface) {
      await surface.setPreset(activePreset);
    }
  });
}

btnAlpha.addEventListener('click', () => {
  stackedAlpha = !stackedAlpha;
  btnAlpha.textContent = `Stacked Alpha: ${stackedAlpha ? 'ON' : 'OFF'}`;
  btnAlpha.classList.toggle('active', stackedAlpha);
  void restartSurface();
});

sliderSpeed.addEventListener('input', () => {
  speed = Number(sliderSpeed.value);
  valSpeed.textContent = `${speed.toFixed(2)}x`;
  void surface?.setUniforms({ speed });
});

sliderIntensity.addEventListener('input', () => {
  intensity = Number(sliderIntensity.value);
  valIntensity.textContent = intensity.toFixed(2);
  void surface?.setUniforms({ intensity });
});

btnTintApply.addEventListener('click', () => {
  tintHex = inputTint.value;
  void surface?.setUniforms({ tintHex });
  setOutput({ appliedTint: tintHex });
});

btnTintClear.addEventListener('click', () => {
  tintHex = '';
  void surface?.setUniforms({ tintHex: '' });
  setOutput({ appliedTint: null });
});

btnCompile.addEventListener('click', async () => {
  try {
    const customId = 'custom-prism-wave';
    const res = await NativeShader.compileShader({
      id: customId,
      metalSource: `
        fragment float4 fs_custom(VSOut in [[stage_in]], constant ShaderUniforms &u [[buffer(0)]]) {
          bool isAlphaHalf = false;
          float2 uv = resolveStackedUV(in.uv, u, isAlphaHalf);
          float t = u.time * u.speed;
          float wave = 0.5 + 0.5 * sin((uv.x * 10.0 + uv.y * 6.0) + t * 2.5);
          float3 rgb = iridescence(wave * 0.9, t * 0.5) * (0.8 + 0.4 * u.intensity);
          float alpha = (1.0 - smoothstep(0.2, 0.95, length((uv - 0.5) * 1.8))) * 0.9;
          return finalizeOutput(rgb, alpha, uv, isAlphaHalf, u);
        }
      `,
      glslSource: `
        void main() {
          float t = u_time * u_speed;
          float wave = 0.5 + 0.5 * sin((v_uv.x * 10.0 + v_uv.y * 6.0) + t * 2.5);
          vec3 rgb = 0.55 + 0.45 * cos(6.28318 * (wave + vec3(0.0, 0.33, 0.67) + t * 0.15));
          float alpha = (1.0 - smoothstep(0.2, 0.95, length((v_uv - 0.5) * 1.8))) * 0.9;
          if (u_alphaMode < 0.5) {
            fragColor = vec4(mix(vec3(0.05, 0.08, 0.15), rgb * u_intensity, alpha), 1.0);
          } else {
            fragColor = vec4(rgb * alpha * u_intensity, alpha);
          }
        }
      `,
    });
    const list = await NativeShader.listPresets();
    setOutput({ compileResult: res, availablePresets: list.presets });
    if (res.compiled) {
      activePreset = customId;
      mPreset.textContent = customId;
      for (const other of presetButtons) other.classList.remove('active');
      await surface?.setPreset(customId);
    }
  } catch (error) {
    setOutput(`Compile error: ${error?.message ?? error}`);
  }
});

btnVersion.addEventListener('click', async () => {
  try {
    const [ver, presets] = await Promise.all([NativeShader.getPluginVersion(), NativeShader.listPresets()]);
    setOutput({ version: ver.version, presets: presets.presets });
  } catch (error) {
    setOutput(`Error: ${error?.message ?? error}`);
  }
});

btnModal.addEventListener('click', () => modalBackdrop.showModal());
btnCloseModal.addEventListener('click', () => modalBackdrop.close());
modalBackdrop.addEventListener('click', (event) => {
  if (event.target === modalBackdrop) modalBackdrop.close();
});

void restartSurface();

onLeave(() => restarting.then(() => surface?.stop()));
