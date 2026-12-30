import type { SendSurfaceCommandResult, SurfaceTelemetry } from './definitions';
import { NativeSurfaceClient } from './surface-client';

const SafeHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined' ? HTMLElement : (class {} as unknown as typeof HTMLElement);

/**
 * Zero-framework Custom Element: `<native-surface producer="demo-metal" fps="60" alpha></native-surface>`
 * Participates in normal DOM flow, scrolling, CSS z-index, border-radius, transforms, and overlays.
 */
export class NativeSurfaceElement extends SafeHTMLElement {
  private canvas: HTMLCanvasElement;
  private client: NativeSurfaceClient | null = null;

  static get observedAttributes(): string[] {
    return ['producer', 'fps', 'bitrate', 'alpha', 'surface-id', 'options'];
  }

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host {
        display: block;
        position: relative;
        overflow: hidden;
        touch-action: none;
      }
      canvas {
        display: block;
        width: 100%;
        height: 100%;
        touch-action: none;
      }
    `;
    this.canvas = document.createElement('canvas');
    shadow.append(style, this.canvas);
  }

  connectedCallback(): void {
    void this.restart();
  }

  disconnectedCallback(): void {
    void this.client?.stop();
    this.client = null;
  }

  attributeChangedCallback(): void {
    if (this.isConnected) {
      void this.restart();
    }
  }

  public async restart(): Promise<void> {
    if (this.client) {
      await this.client.stop();
      this.client = null;
    }

    const producer = this.getAttribute('producer') || 'demo-metal';
    const fps = Number(this.getAttribute('fps') || '60');
    const bitrate = Number(this.getAttribute('bitrate') || '12000000');
    const alpha = this.hasAttribute('alpha');
    const surfaceId = this.getAttribute('surface-id') || undefined;
    let parsedOptions: Record<string, string> | undefined;
    const rawOptions = this.getAttribute('options');
    if (rawOptions) {
      try {
        const obj = JSON.parse(rawOptions) as Record<string, unknown>;
        parsedOptions = {};
        for (const [k, v] of Object.entries(obj)) {
          parsedOptions[k] = String(v);
        }
      } catch {
        parsedOptions = undefined;
      }
    }

    this.client = new NativeSurfaceClient(this.canvas, {
      surfaceId,
      producer,
      fps: Number.isFinite(fps) ? fps : 60,
      bitrate: Number.isFinite(bitrate) ? bitrate : 12_000_000,
      alpha,
      options: parsedOptions,
      onTelemetry: (stats: SurfaceTelemetry) => {
        this.dispatchEvent(new CustomEvent('telemetry', { detail: stats }));
      },
      onError: (err: Error) => {
        this.dispatchEvent(new CustomEvent('surface-error', { detail: err }));
      },
    });

    await this.client.start();
  }

  public async sendCommand(command: string, payload?: Record<string, string>): Promise<SendSurfaceCommandResult> {
    if (!this.client) {
      return { result: {} };
    }
    return this.client.sendCommand(command, payload);
  }
}

export function defineNativeSurfaceElement(tagName = 'native-surface'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, NativeSurfaceElement);
  }
}
