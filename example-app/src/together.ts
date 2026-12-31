import { defineNative3DElement } from '@capgo/capacitor-native-3d';
import { defineNativeChartsElement } from '@capgo/capacitor-native-charts';
import { defineNativeLottieElement } from '@capgo/capacitor-native-lottie';
import { defineNativePopupElement } from '@capgo/capacitor-native-popup';
import { defineNativeShaderElement } from '@capgo/capacitor-native-shader';
import './nav';

const fps = new Map<string, number | string>();
const output = document.getElementById('fps')!;
const render = () => (output.textContent = [...fps].map(([name, value]) => `${name} ${value}`).join(' · ') + ' FPS');

for (const stage of document.querySelectorAll('.stage')) {
  const name = stage.previousElementSibling!.textContent!;
  const surface = [...stage.children].find((child) => child.localName.startsWith('native-'))!;
  fps.set(name, '–');
  surface.addEventListener('telemetry', (event) => {
    fps.set(name, Math.round((event as CustomEvent<{ fps: number }>).detail.fps));
    render();
  });
  for (const type of ['surface-error', 'shader-error', 'popup-error']) {
    surface.addEventListener(type, (event) => {
      fps.set(name, 'error');
      render();
      console.error(name, (event as CustomEvent).detail);
    });
  }
}

let taps = 0;
const tap = document.getElementById('tap')!;
tap.addEventListener('click', () => (tap.textContent = `Tapped ${++taps}`));

defineNativeShaderElement();
defineNative3DElement();
defineNativeChartsElement();
defineNativeLottieElement();
defineNativePopupElement();
