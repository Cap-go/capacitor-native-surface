import { Capacitor } from '@capacitor/core';
import { NativeSurface, NativeSurfaceClient, NativeViewController, type SurfaceTelemetry } from '@capgo/capacitor-native-surface';

import { showStack, stopLab } from './lab';
import { isLeaving, onLeave } from './nav';

const canvas = document.getElementById('gpu-canvas') as HTMLCanvasElement;
const surfaceFrame = document.getElementById('surface-frame') as HTMLDivElement;

const mFps = document.getElementById('m-fps')!;
const mEnc = document.getElementById('m-enc')!;
const mDec = document.getElementById('m-dec')!;
const mBps = document.getElementById('m-bps')!;
const mDrop = document.getElementById('m-drop')!;
const mMode = document.getElementById('m-mode')!;

const btnMetal = document.getElementById('btn-metal') as HTMLButtonElement;
const btnCamera = document.getElementById('btn-camera') as HTMLButtonElement;
const btnAlpha = document.getElementById('btn-alpha') as HTMLButtonElement;
const btnFps = document.getElementById('btn-fps') as HTMLButtonElement;
const btnTilt = document.getElementById('btn-tilt') as HTMLButtonElement;

const btnModal = document.getElementById('btn-modal') as HTMLButtonElement;
const btnCloseModal = document.getElementById('btn-close-modal') as HTMLButtonElement;
const modalBackdrop = document.getElementById('modal-backdrop') as HTMLDialogElement;

const btnMountB = document.getElementById('btn-mount-b') as HTMLButtonElement;
const modeBStatus = document.getElementById('mode-b-status')!;
const modeBSlot = document.getElementById('mode-b-slot') as HTMLDivElement;

let producer: 'demo-metal' | 'demo-camera' = 'demo-metal';
let stackedAlpha = true;
let targetFps = 60;
let client: NativeSurfaceClient | null = null;
let modeBController: NativeViewController | null = null;

const native = Capacitor.isNativePlatform();
btnCamera.hidden = Capacitor.getPlatform() !== 'ios';
if (!native) {
  document.querySelector('.sub')!.textContent = 'Capacitor 9 · Browser preview · Canvas 2D';
  btnMetal.hidden = btnFps.hidden = true;
  document.getElementById('native-host')!.hidden = true;
  for (const metric of [mEnc, mDec, mBps, mDrop]) metric.parentElement!.hidden = true;
  mMode.textContent = 'Canvas 2D';
  btnAlpha.textContent = 'Transparency: ON';
}

function updateTelemetry(stats: SurfaceTelemetry): void {
  mFps.textContent = `${stats.fps}`;
  if (!native) return;
  mEnc.textContent = `${stats.nativeEncodeMs.toFixed(2)} ms`;
  mDec.textContent = `${stats.webDecodeMs.toFixed(2)} ms`;
  mBps.textContent = `${stats.bitrateMbps.toFixed(1)} Mbps`;
  mDrop.textContent = `${stats.droppedFrames}`;
  mMode.textContent = stats.rendererMode;
}

let restarting: Promise<void> = Promise.resolve();

// Serialized so a restart never overlaps another one or the leave cleanup.
function restartSurface(): Promise<void> {
  const run = restarting.then(replaceSurface);
  restarting = run.catch(() => undefined);
  return run;
}

async function replaceSurface(): Promise<void> {
  if (client) {
    await client.stop();
    client = null;
  }
  if (isLeaving()) return;

  // Replace canvas if it was transferred to an OffscreenCanvas worker
  const freshCanvas = canvas.cloneNode(false) as HTMLCanvasElement;
  const activeCanvas = document.getElementById('gpu-canvas') as HTMLCanvasElement;
  if (producer === 'demo-camera') freshCanvas.style.objectFit = 'cover';
  activeCanvas.replaceWith(freshCanvas);

  client = new NativeSurfaceClient(freshCanvas, {
    surfaceId: `bench_${producer}`,
    producer,
    fps: targetFps,
    bitrate: targetFps >= 120 ? 18_000_000 : 12_000_000,
    alpha: producer === 'demo-metal' ? stackedAlpha : false,
    onTelemetry: updateTelemetry,
    onError: (err) => {
      mMode.textContent = `err: ${err.message.slice(0, 24)}`;
    },
  });

  try {
    await client.start();
  } catch (error) {
    mMode.textContent = error instanceof Error ? error.message : String(error);
  }
}

btnMetal.addEventListener('click', () => {
  producer = 'demo-metal';
  btnAlpha.disabled = false;
  btnMetal.classList.add('active');
  btnCamera.classList.remove('active');
  void restartSurface();
});

btnCamera.addEventListener('click', () => {
  producer = 'demo-camera';
  btnAlpha.disabled = true;
  btnCamera.classList.add('active');
  btnMetal.classList.remove('active');
  void restartSurface();
});

btnAlpha.addEventListener('click', () => {
  stackedAlpha = !stackedAlpha;
  btnAlpha.textContent = `${native ? 'Stacked Alpha' : 'Transparency'}: ${stackedAlpha ? 'ON' : 'OFF'}`;
  btnAlpha.classList.toggle('active', stackedAlpha);
  void restartSurface();
});

btnFps.addEventListener('click', () => {
  targetFps = targetFps === 60 ? 120 : 60;
  btnFps.textContent = `${targetFps} FPS`;
  void restartSurface();
});

btnTilt.addEventListener('click', () => {
  const tilted = surfaceFrame.classList.toggle('tilted');
  btnTilt.textContent = `CSS 3D Tilt: ${tilted ? 'ON' : 'OFF'}`;
  btnTilt.classList.toggle('active', tilted);
});

btnModal.addEventListener('click', () => {
  modalBackdrop.showModal();
});
btnCloseModal.addEventListener('click', () => modalBackdrop.close());
modalBackdrop.addEventListener('click', (e) => {
  if (e.target === modalBackdrop) modalBackdrop.close();
});
if (native) void NativeSurface.addListener('nativeViewEvent', (ev) => {
  modeBStatus.textContent = `Native tap #${ev.count ?? 0} on ${ev.surfaceId}`;
});

const ios = Capacitor.getPlatform() === 'ios';
const glassButton = document.getElementById('glass-tap')!;
glassButton.addEventListener('click', () => {
  if (ios && modeBController) void NativeSurface.tapGlass?.({ surfaceId: modeBController.surfaceId });
});

btnMountB.addEventListener('click', async () => {
  if (modeBController) {
    await modeBController.unmount();
    modeBController = null;
    document.body.classList.remove('glass-mounted');
    glassButton.hidden = true;
    modeBSlot.querySelector('span')!.hidden = false;
    btnMountB.textContent = 'Mount Mode B View';
    modeBStatus.textContent = 'Unmounted';
    return;
  }
  modeBController = new NativeViewController(modeBSlot, {
    surfaceId: 'bench_glass_card',
    viewType: 'demo-native-glass',
    placement: ios ? 'underlay' : 'overlay',
    options: { title: 'Real Native Blur / Ad Slot' },
  });
  const resolved = await modeBController.mount();
  modeBSlot.querySelector('span')!.hidden = true;
  document.body.classList.toggle('glass-mounted', ios);
  glassButton.hidden = !ios;
  await modeBController.syncGeometry();
  btnMountB.textContent = 'Unmount Mode B View';
  modeBStatus.textContent = `Mounted (${resolved})`;
});


let mapController: NativeSurfaceClient | null = null;
const mapSlot = document.getElementById('map-slot')!;
const mapButton = document.getElementById('btn-map') as HTMLButtonElement;
const mapStatus = document.getElementById('map-status')!;
document.getElementById('nearby')!.hidden = Capacitor.getPlatform() !== 'ios';

mapButton.addEventListener('click', async () => {
  mapButton.disabled = true;
  try {
    if (mapController) {
      await mapController.stop();
      mapSlot.replaceChildren();
      mapController = null;
    } else {
      mapSlot.hidden = false;
      mapButton.scrollIntoView({ block: 'end' });
      const mapCanvas = document.createElement('canvas');
      mapCanvas.setAttribute('aria-label', 'Map of 5,000 generated pins. Drag to pan and pinch to zoom.');
      mapSlot.replaceChildren(mapCanvas);
      const controller = new NativeSurfaceClient(mapCanvas, {
        surfaceId: 'bench_map',
        producer: 'demo-nearby-map',
        fps: 60,
        bitrate: 16_000_000,
        onError: (error) => { mapStatus.textContent = error.message; },
      });
      // Tracked before start so leaving during startup still stops it.
      mapController = controller;
      try {
        await controller.start();
      } catch (error) {
        mapController = null;
        await controller.stop();
        mapSlot.replaceChildren();
        throw error;
      }
    }
    mapStatus.textContent = 'MapKit · Canvas';
  } catch (error) {
    mapStatus.textContent = error instanceof Error ? error.message : 'Map unavailable';
  } finally {
    mapSlot.hidden = !mapController;
    mapButton.textContent = mapController ? 'Close map' : 'Open canvas map';
    mapButton.setAttribute('aria-expanded', String(!!mapController));
    mapButton.disabled = false;
  }
});

void restartSurface();


const demos = document.getElementById('demos')!;
const lab = document.getElementById('lab')!;
const openLab = document.getElementById('open-lab') as HTMLButtonElement;
const original = document.getElementById('original') as HTMLButtonElement;

async function switchTab(toLab: boolean) {
  if (lab.hidden !== toLab || mapButton.disabled) return;
  openLab.disabled = original.disabled = true;
  try {
    if (toLab) {
      await Promise.all([client?.stop(), mapController?.stop(), modeBController?.unmount()]);
      client = mapController = modeBController = null;
      mapSlot.replaceChildren();
      mapSlot.hidden = glassButton.hidden = true;
      mapButton.textContent = 'Open canvas map';
      mapButton.setAttribute('aria-expanded', 'false');
      document.body.classList.remove('glass-mounted');
      modeBSlot.querySelector('span')!.hidden = false;
      btnMountB.textContent = 'Mount Mode B View';
      modeBStatus.textContent = 'Unmounted';
    } else await stopLab();
    demos.hidden = toLab;
    lab.hidden = !toLab;
    original.classList.toggle('active', !toLab);
    openLab.classList.toggle('active', toLab);
    if (toLab) await showStack();
    else await restartSurface();
  } finally {
    openLab.disabled = original.disabled = false;
  }
}
openLab.onclick = () => void switchTab(true);
original.onclick = () => void switchTab(false);

onLeave(() =>
  Promise.all([restarting.then(() => client?.stop()), mapController?.stop(), modeBController?.unmount(), stopLab()]),
);
