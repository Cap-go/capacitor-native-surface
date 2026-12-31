import './style.css';
import '../../nav';

import { NativeCharts, defineNativeChartsElement } from '@capgo/capacitor-native-charts';

defineNativeChartsElement();


const chartEl = document.getElementById('main-chart');
const stageCard = document.getElementById('stage-card');
const hudFps = document.getElementById('hud-fps');
const hudMode = document.getElementById('hud-mode');
const hudPoints = document.getElementById('hud-points');
const hudTiming = document.getElementById('hud-timing');
const livePriceEl = document.getElementById('live-price');
const liveDeltaEl = document.getElementById('live-delta');
const logEl = document.getElementById('plugin-log');

const typeButtons = Array.from(document.querySelectorAll('#chart-type-buttons button'));
const btnGen1k = document.getElementById('btn-gen-1k');
const btnGen10k = document.getElementById('btn-gen-10k');
const btnGen50k = document.getElementById('btn-gen-50k');
const btnLiveStream = document.getElementById('btn-live-stream');
const btnToggleAlpha = document.getElementById('btn-toggle-alpha');
const btnVersion = document.getElementById('btn-version');
const zoomSlider = document.getElementById('zoom-slider');
const panSlider = document.getElementById('pan-slider');
const zoomVal = document.getElementById('zoom-val');
const panVal = document.getElementById('pan-val');

let currentChartType = 'area';
let totalPoints = 10_000;
let liveTimer = null;
let alphaEnabled = false;
let currentPrice = 148.5;
const baselinePrice = 148.5;

function setLog(message) {
  logEl.textContent = typeof message === 'string' ? message : JSON.stringify(message, null, 2);
}

function updatePriceBadge(price) {
  livePriceEl.textContent = `$${price.toFixed(2)}`;
  const pct = ((price - baselinePrice) / baselinePrice) * 100;
  liveDeltaEl.textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
  liveDeltaEl.className = `delta ${pct >= 0 ? 'positive' : 'negative'}`;
}

chartEl.addEventListener('telemetry', (event) => {
  const stats = event.detail;
  hudFps.textContent = `${stats.fps.toFixed(1)} FPS`;
  hudMode.textContent = stats.rendererMode;
  hudTiming.textContent = `enc ${stats.nativeEncodeMs.toFixed(1)}ms · dec ${stats.webDecodeMs.toFixed(1)}ms`;
});

chartEl.addEventListener('surface-error', (event) => {
  setLog(`Surface error: ${event.detail?.message ?? event.detail}`);
});

for (const button of typeButtons) {
  button.addEventListener('click', async () => {
    const nextType = button.dataset.type;
    if (!nextType) return;
    currentChartType = nextType;
    for (const other of typeButtons) {
      other.classList.toggle('active', other === button);
    }
    chartEl.setAttribute('chart-type', nextType);
    const result = await chartEl.generateDemoData({ count: totalPoints, chartType: nextType });
    hudPoints.textContent = `${result.count.toLocaleString()} pts`;
    setLog(`Switched to ${nextType} (${result.count.toLocaleString()} points)`);
  });
}

async function loadDemoCount(count, activeBtn) {
  for (const btn of [btnGen1k, btnGen10k, btnGen50k]) {
    btn.classList.toggle('active', btn === activeBtn);
  }
  const t0 = performance.now();
  const res = await chartEl.generateDemoData({ count, chartType: currentChartType });
  const elapsed = (performance.now() - t0).toFixed(1);
  totalPoints = res.count;
  hudPoints.textContent = `${totalPoints.toLocaleString()} pts`;
  setLog(`Generated ${totalPoints.toLocaleString()} native samples in ${elapsed} ms`);
}

btnGen1k.addEventListener('click', () => void loadDemoCount(1_000, btnGen1k));
btnGen10k.addEventListener('click', () => void loadDemoCount(10_000, btnGen10k));
btnGen50k.addEventListener('click', () => void loadDemoCount(50_000, btnGen50k));

btnLiveStream.addEventListener('click', () => {
  if (liveTimer !== null) {
    clearInterval(liveTimer);
    liveTimer = null;
    btnLiveStream.textContent = 'Start Live Ticks';
    btnLiveStream.classList.remove('active');
    setLog('Live tick stream paused.');
    return;
  }

  btnLiveStream.textContent = 'Stop Live Ticks';
  btnLiveStream.classList.add('active');
  setLog('Streaming live ticks at 20 Hz via appendPoint()...');

  liveTimer = window.setInterval(() => {
    const open = currentPrice;
    const shock = (Math.random() - 0.492) * 1.35;
    const close = Math.max(15, open + shock);
    const high = Math.max(open, close) + Math.random() * 0.55;
    const low = Math.max(10, Math.min(open, close) - Math.random() * 0.55);
    currentPrice = close;
    totalPoints += 1;
    hudPoints.textContent = `${totalPoints.toLocaleString()} pts`;
    updatePriceBadge(close);
    void chartEl.appendPoint({
      value: close,
      timestamp: Date.now(),
      open,
      high,
      low,
      close,
    });
  }, 50);
});

btnToggleAlpha.addEventListener('click', () => {
  alphaEnabled = !alphaEnabled;
  btnToggleAlpha.textContent = `Stacked Alpha: ${alphaEnabled ? 'On' : 'Off'}`;
  btnToggleAlpha.classList.toggle('active', alphaEnabled);
  stageCard.classList.toggle('alpha-mesh', alphaEnabled);
  if (alphaEnabled) {
    chartEl.setAttribute('alpha', 'true');
  } else {
    chartEl.setAttribute('alpha', 'false');
  }
  setLog(`Stacked RGB+Alpha transparency ${alphaEnabled ? 'enabled' : 'disabled'}.`);
});

btnVersion.addEventListener('click', async () => {
  try {
    const res = await NativeCharts.getPluginVersion();
    setLog(res);
  } catch (error) {
    setLog(`Error: ${error?.message ?? error}`);
  }
});

zoomSlider.addEventListener('input', () => {
  const zoom = Number(zoomSlider.value);
  zoomVal.textContent = `${zoom.toFixed(1)}x`;
  void chartEl.setViewport({ zoom, panOffset: Number(panSlider.value) });
});

panSlider.addEventListener('input', () => {
  const panOffset = Number(panSlider.value);
  panVal.textContent = `${Math.round(panOffset * 100)}%`;
  void chartEl.setViewport({ zoom: Number(zoomSlider.value), panOffset });
});
