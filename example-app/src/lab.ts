import { Capacitor } from '@capacitor/core';
import { NativeSurfaceClient, type SurfaceTelemetry } from '@capgo/capacitor-native-surface';
import './lab.css';

const byId = (id: string) => document.getElementById(id)!;
const select = (id: string) => byId(id) as HTMLSelectElement;
const native = Capacitor.isNativePlatform();
const stage = byId('stack');
const history = byId('samples');
const banner = byId('limit');
const ramp = byId('ramp') as HTMLButtonElement;
const orb = 'demo-metal';
const popup = 'native-view-canvas';
const settings = [select('source'), select('size'), select('rate')];
const addButtons = document.querySelectorAll<HTMLButtonElement>('[data-add]');

interface Layer {
  client: NativeSurfaceClient;
  canvas: HTMLCanvasElement;
  last: number;
  stats?: SurfaceTelemetry;
  failed?: boolean;
  samples: number;
}
let layers: Layer[] = [];
let showcase = false;
let nextStep = 0;
let slowSince = 0;
let hardFailure = false;
let changed = 0;
let timer: number | undefined;
const limits = new Map<string, string>();

function controls() {
  const full = layers.length >= 20;
  for (const button of addButtons) button.disabled = full || hardFailure || !!nextStep;
  ramp.disabled = full || hardFailure;
  ramp.textContent = nextStep ? 'Pause ramp' : 'Auto-Ramp to Limit';
  for (const input of settings) input.disabled = !showcase && !!layers.length;
}

function record(key: string, reason: string, hard = false) {
  if (!limits.has(key)) limits.set(key, `${layers.length} pairs · ${layers.length * 2} layers — ${reason}`);
  banner.textContent = [...limits.values()].join('\n');
  banner.classList.add('warning');
  if (hard) {
    hardFailure = true;
    nextStep = 0;
    controls();
  }
}

function mount(canvas: HTMLCanvasElement, producer: string, width: number, height: number, fps: number, alpha = true) {
  const index = layers.length;
  const fail = (error: unknown) => {
    if (layers[index] !== layer || layer.failed) return;
    layer.failed = true;
    record('failure', `#${index + 1} ${error instanceof Error ? error.message : String(error)}`, true);
    void layer.client.stop();
    sample();
  };
  const client = new NativeSurfaceClient(canvas, {
    producer,
    width,
    height,
    fps,
    alpha,
    autoResize: false,
    useWorker: false,
    bitrate: 3_000_000,
    options:
      producer === popup
        ? {
            viewType: 'demo-native-popup',
            continuous: '1',
            badge: showcase ? 'L5 NATIVE' : 'NATIVE ' + (index + 1),
            title: 'Native popup',
            message: 'Tap the native button',
            cta: 'Tap me',
          }
        : undefined,
    onTelemetry(stats) {
      if (layers[index] !== layer || layer.failed) return;
      layer.stats = stats;
      layer.samples++;
      layer.last = performance.now();
      if (stats.rendererReason) record('fallback', stats.rendererReason + ' → 2D');
    },
    onError: fail,
  });
  const layer: Layer = { client, canvas, last: performance.now(), samples: 0 };
  layers.push(layer);
  void client.start().catch(fail);
}

function sample() {
  const now = performance.now();
  const live = layers.filter((l) => !l.failed);
  const ready = live.filter((l) => l.stats);
  const rates = ready.map((l) => (now - l.last > 1500 ? 0 : l.stats!.fps));
  const sum = rates.reduce((a, b) => a + b, 0);
  const min = rates.length ? Math.min(...rates) : 0;
  const avg = ready.length ? sum / ready.length : 0;
  const decode = ready.reduce((a, l) => a + l.stats!.webDecodeMs, 0) / (ready.length || 1);
  const dropped = layers.reduce((a, l) => a + (l.stats?.droppedFrames ?? 0), 0);
  const gl = ready.filter((l) => l.stats?.renderer === 'webgl2').length;
  const renderers = `${gl} / ${ready.length - gl}`;
  const stalled = live.find((l) => now - l.last > (l.stats ? 2500 : 5000));
  const settled = live.length && live.every((l) => l.samples >= 2) && now - changed >= 900;
  if (!showcase && native && !hardFailure) {
    if (stalled) record('stall', `#${layers.indexOf(stalled) + 1} stopped delivering frames`, true);
    if (settled && min < 30) record('slow', `Minimum ${min.toFixed(1)} FPS`);
    if (settled && min < 15) {
      slowSince ||= now;
      if (now - slowSince >= 1000) record('halt', 'Below 15 FPS for 1s', true);
    } else slowSince = 0;
  }
  const values = [
    native ? ready.filter((l) => now - l.last <= 1500).length : 0,
    layers.length * 2,
    sum.toFixed(1),
    min.toFixed(1),
    dropped,
    decode.toFixed(2),
    renderers,
  ];
  byId('metrics')
    .querySelectorAll('strong')
    .forEach((el, i) => (el.textContent = String(values[i])));
  if (showcase || !layers.length) return;
  const status = hardFailure
    ? 'Failed'
    : !native
      ? 'Preview'
      : !settled
        ? 'Warmup'
        : ready.length > gl
          ? '2D fallback'
          : min < 30
            ? 'Slow'
            : 'OK';
  let row = history.firstElementChild as HTMLTableRowElement | null;
  if (row?.dataset.count !== String(layers.length)) {
    row = document.createElement('tr');
    row.dataset.count = String(layers.length);
    history.prepend(row);
    for (let i = 0; i < 7; i++) row.insertCell();
  }
  const cells = [layers.length * 2, avg.toFixed(1), min.toFixed(1), decode.toFixed(2), dropped, renderers, status];
  cells.forEach((v, i) => (row.cells[i].textContent = String(v)));
  if (nextStep && now >= nextStep && !slowSince && (!native || (settled && min >= 15))) add(1);
}

export async function stopLab() {
  clearInterval(timer);
  nextStep = slowSince = 0;
  const previous = layers;
  layers = [];
  stage.replaceChildren();
  stage.hidden = true;
  hardFailure = false;
  showcase = false;
  controls();
  sample();
  await Promise.all(previous.map((l) => l.client.stop()));
  // Discarded canvases can otherwise occupy context slots until the next GC.
  for (const layer of previous) {
    if (layer.stats?.renderer === 'webgl2') {
      layer.canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
    }
  }
}

let generation = 0;
async function reset(show: boolean) {
  const run = ++generation;
  await stopLab();
  if (run !== generation || byId('lab').hidden) return false;
  history.replaceChildren();
  limits.clear();
  banner.classList.remove('warning');
  banner.textContent = native ? 'No limit detected' : 'Browser preview · simulated canvases only';
  showcase = show;
  stage.hidden = false;
  stage.className = show ? 'showcase' : 'stress';
  timer = window.setInterval(sample, 250);
  return true;
}

export async function showStack() {
  if (!(await reset(true))) return;
  stage.append((byId('showcase-template') as HTMLTemplateElement).content.cloneNode(true));
  const [base, middle, top] = stage.querySelectorAll('canvas');
  mount(base, select('base').value, 480, 480, 60, false);
  mount(middle, orb, 320, 320, 60);
  mount(top, popup, 360, 240, 30);
  let taps = 0;
  byId('count').onclick = () => (byId('count').textContent = 'Taps · ' + ++taps);
  byId('angle').onclick = () => middle.classList.toggle('angled');
  byId('front').onclick = () => (byId('modal-backdrop') as HTMLDialogElement).showModal();
  controls();
}

function add(count: number) {
  const [width, height] = settings[1].value.split('x').map(Number);
  for (let n = 0; n < count && layers.length < 20 && !hardFailure; n++) {
    const i = layers.length;
    const z = 10 + i * 2;
    const canvas = document.createElement('canvas');
    const button = document.createElement('button');
    const left = (i % 4) * 19;
    const top = Math.floor(i / 4) * 16 + (i % 4) * 3;
    canvas.style.cssText = `z-index:${z};left:${left}%;top:${top}%`;
    button.style.cssText = `z-index:${z + 1};left:${left + 1}%;top:${top + 1}%`;
    button.textContent = `N${z}·H${z + 1}`;
    button.onclick = () => {
      button.classList.toggle('active');
      canvas.classList.toggle('angled');
    };
    stage.append(canvas, button);
    const source = settings[0].value;
    mount(canvas, source === 'mixed' ? (i % 2 ? popup : orb) : source, width, height, Number(settings[2].value));
  }
  changed = performance.now();
  if (nextStep) nextStep = layers.length >= 20 ? 0 : changed + 2000;
  controls();
}

async function begin(count: number, auto = false) {
  if ((showcase || !layers.length) && !(await reset(false))) return;
  if (auto) nextStep = performance.now() + 2000;
  add(count);
}
for (const button of addButtons) button.onclick = () => void begin(Number(button.dataset.add));
ramp.onclick = () => {
  if (nextStep) {
    nextStep = 0;
    controls();
  } else void begin(1, true);
};
byId('stop-all').onclick = () => {
  generation++;
  void stopLab();
};
byId('show-stack').onclick = showStack;
select('base').onchange = showStack;
if (Capacitor.getPlatform() !== 'ios') select('base').options[1].disabled = true;
window.addEventListener('pagehide', () => void stopLab());
