import './style.css';
import { isLeaving, onLeave } from '../../nav';

import { NativePopup, NativePopupSurface, defineNativePopupElement } from '@capgo/capacitor-native-popup';

defineNativePopupElement();

const STYLE_PRESETS = {
  'glass-card': {
    badge: 'NATIVE GLASS CARD',
    title: 'Deploy Live Update?',
    message: 'Push v9.0.0 instantly to iOS & Android with native glass alpha transparency.',
    actions: [
      { id: 'deploy', title: 'Deploy Now', role: 'default' },
      { id: 'rollback', title: 'Rollback Release', role: 'destructive' },
      { id: 'cancel', title: 'Cancel', role: 'cancel' },
    ],
  },
  popover: {
    badge: 'QUICK POPOVER',
    title: 'Channel Settings',
    message: 'Switch rollout channel or trigger an immediate background check.',
    actions: [
      { id: 'prod', title: 'Production Channel', role: 'default' },
      { id: 'beta', title: 'Switch to Beta', role: 'cancel' },
    ],
  },
  'action-sheet': {
    badge: 'ACTION SHEET',
    title: 'Manage Build Bundle',
    message: 'Choose an action for build #418',
    actions: [
      { id: 'promote', title: 'Promote to Production', role: 'default' },
      { id: 'share', title: 'Copy Preview Link', role: 'default' },
      { id: 'delete', title: 'Delete Bundle', role: 'destructive' },
      { id: 'cancel', title: 'Cancel', role: 'cancel' },
    ],
  },
  'context-menu': {
    badge: '',
    title: 'Surface Actions',
    message: '',
    actions: [
      { id: 'duplicate', title: 'Duplicate Layer', role: 'default' },
      { id: 'inspect', title: 'Inspect Telemetry', role: 'default' },
      { id: 'remove', title: 'Remove Layer', role: 'destructive' },
    ],
  },
  alert: {
    badge: 'SECURITY CHECK',
    title: 'Revoke Signing Key?',
    message: 'Devices running older builds will need a fresh certificate before updating.',
    actions: [
      { id: 'cancel', title: 'Cancel', role: 'cancel' },
      { id: 'revoke', title: 'Revoke Key', role: 'destructive' },
    ],
  },
};

const stageBackdrop = document.getElementById('stage-backdrop');
const canvasEl = document.getElementById('popup-canvas');
const nativeHostEl = document.getElementById('popup-native-host');
const modeBadge = document.getElementById('active-mode-badge');
const telemetryEl = document.getElementById('telemetry-readout');
const logEl = document.getElementById('event-log');

const badgeInput = document.getElementById('input-badge');
const titleInput = document.getElementById('input-title');
const messageInput = document.getElementById('input-message');
const visibleBtn = document.getElementById('toggle-visible');

let currentStyle = 'glass-card';
let currentTheme = 'dark';
let currentMode = 'canvas';
let isVisible = true;
let popupSurface = null;
const logLines = [];

const appendLog = (line) => {
  const ts = new Date().toLocaleTimeString();
  logLines.unshift(`[${ts}] ${line}`);
  if (logLines.length > 25) logLines.pop();
  logEl.textContent = logLines.join('\n');
};


let mounting = Promise.resolve();

// Serialized so overlapping mode switches never orphan a running popup.
function mountSurface() {
  const run = mounting.then(replaceSurface);
  mounting = run.catch(() => undefined);
  return run;
}

async function replaceSurface() {
  if (popupSurface) {
    await popupSurface.stop();
    popupSurface = null;
  }
  if (isLeaving()) return;

  // Recreate canvas element so OffscreenCanvas transfer never collides across restarts
  const freshCanvas = document.createElement('canvas');
  freshCanvas.id = 'popup-canvas';
  freshCanvas.className = 'popup-canvas';
  const existingCanvas = document.getElementById('popup-canvas');
  existingCanvas.replaceWith(freshCanvas);

  const isNativeView = currentMode === 'native-view';
  freshCanvas.hidden = isNativeView;
  nativeHostEl.hidden = !isNativeView;
  modeBadge.textContent = isNativeView ? 'Mode B · Native View Host' : 'Mode A · Transparent Canvas';

  const preset = STYLE_PRESETS[currentStyle];
  const target = isNativeView ? nativeHostEl : freshCanvas;

  popupSurface = new NativePopupSurface(target, {
    mode: currentMode,
    placement: 'same-layer',
    alpha: true,
    style: currentStyle,
    theme: currentTheme,
    badge: badgeInput.value,
    title: titleInput.value,
    message: messageInput.value,
    actions: preset.actions,
    visible: isVisible,
    onAction: (event) => {
      appendLog(`popupAction -> actionId="${event.actionId}" title="${event.title}" (surface=${event.surfaceId})`);
    },
    onTelemetry: (stats) => {
      telemetryEl.textContent = `${stats.rendererMode} · ${stats.width}x${stats.height} · alpha=${stats.stackedAlpha} · ${stats.fps} fps`;
    },
    onError: (err) => {
      appendLog(`ERROR: ${err.message}`);
    },
  });

  await popupSurface.start();
  appendLog(`Started ${currentMode} popup (${currentStyle}, theme=${currentTheme})`);
}

document.getElementById('style-buttons').addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-style]');
  if (!btn) return;
  currentStyle = btn.dataset.style;
  for (const el of document.querySelectorAll('#style-buttons button')) {
    el.classList.toggle('active', el === btn);
  }
  const preset = STYLE_PRESETS[currentStyle];
  badgeInput.value = preset.badge;
  titleInput.value = preset.title;
  messageInput.value = preset.message;

  await popupSurface?.update({
    style: currentStyle,
    badge: preset.badge,
    title: preset.title,
    message: preset.message,
    actions: preset.actions,
    visible: true,
  });
  isVisible = true;
  visibleBtn.textContent = 'Hide Popup';
  appendLog(`Switched style -> ${currentStyle}`);
});

document.getElementById('theme-buttons').addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-theme]');
  if (!btn) return;
  currentTheme = btn.dataset.theme;
  for (const el of document.querySelectorAll('#theme-buttons button')) {
    el.classList.toggle('active', el === btn);
  }
  await popupSurface?.update({ theme: currentTheme });
  appendLog(`Switched theme -> ${currentTheme}`);
});

document.getElementById('mode-buttons').addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-mode]');
  if (!btn) return;
  const nextMode = btn.dataset.mode;
  if (nextMode === currentMode) return;
  currentMode = nextMode;
  for (const el of document.querySelectorAll('#mode-buttons button')) {
    el.classList.toggle('active', el === btn);
  }
  await mountSurface();
});

document.getElementById('apply-update').addEventListener('click', async () => {
  await popupSurface?.update({
    badge: badgeInput.value,
    title: titleInput.value,
    message: messageInput.value,
  });
  appendLog(`Updated copy -> "${titleInput.value}"`);
});

visibleBtn.addEventListener('click', async () => {
  isVisible = !isVisible;
  visibleBtn.textContent = isVisible ? 'Hide Popup' : 'Show Popup';
  await popupSurface?.setVisible(isVisible);
  appendLog(`Visibility -> ${isVisible}`);
});

document.getElementById('force-redraw').addEventListener('click', async () => {
  await popupSurface?.redraw();
  appendLog('Sent redraw command');
});

document.getElementById('get-version').addEventListener('click', async () => {
  try {
    const res = await NativePopup.getPluginVersion();
    appendLog(`getPluginVersion() -> ${JSON.stringify(res)}`);
  } catch (err) {
    appendLog(`getPluginVersion error: ${err?.message ?? err}`);
  }
});

document.getElementById('clear-log').addEventListener('click', () => {
  logLines.length = 0;
  logEl.textContent = 'Log cleared.';
});

if (stageBackdrop && canvasEl) {
  void mountSurface();
}

onLeave(() => mounting.then(() => popupSurface?.stop()));
