import { Capacitor } from '@capacitor/core';

import type { NativeViewPlacement, Rect } from './definitions';
import { NativeSurface } from './plugin';

export interface NativeViewBindingOptions {
  surfaceId?: string;
  viewType: string;
  placement?: NativeViewPlacement;
  scrollContainer?: HTMLElement | null;
  options?: Record<string, string>;
}

/**
 * Mode B DOM controller: mounts a genuine native UIView / Android View (AdMob, MKMapView, UIVisualEffectView)
 * synchronized to a DOM placeholder, with `same-layer` support on iOS and zero screenshot PNGs.
 */
export class NativeViewController {
  public readonly surfaceId: string;
  private readonly element: HTMLElement;
  private readonly options: NativeViewBindingOptions;
  private resizeObserver: ResizeObserver | null = null;
  private scrollTarget: EventTarget | null = null;
  private onScrollBound: (() => void) | null = null;
  private rafPending = false;
  private mounted = false;
  private visible = true;
  private resolvedPlacement: NativeViewPlacement | null = null;

  constructor(element: HTMLElement, options: NativeViewBindingOptions) {
    this.element = element;
    this.options = options;
    this.surfaceId = options.surfaceId ?? `nview_${Math.random().toString(36).slice(2, 10)}`;
  }

  public async mount(): Promise<NativeViewPlacement> {
    if (this.mounted) return this.resolvedPlacement ?? this.options.placement ?? 'same-layer';
    this.mounted = true;

    if (!Capacitor.isNativePlatform()) {
      this.resolvedPlacement = this.options.placement ?? 'same-layer';
      return this.resolvedPlacement;
    }

    const rect = this.readRect(this.element);
    const scrollContainerRect = this.options.scrollContainer ? this.readRect(this.options.scrollContainer) : undefined;

    let result: { resolvedPlacement: NativeViewPlacement };
    try {
      result = await NativeSurface.mountNativeView({
        surfaceId: this.surfaceId,
        viewType: this.options.viewType,
        rect,
        scrollContainerRect,
        placement: this.options.placement ?? 'same-layer',
        options: this.options.options,
      });
    } catch (error) {
      this.mounted = false;
      this.resolvedPlacement = null;
      throw error;
    }

    if (!this.mounted) {
      // Unmounted while mountNativeView was in flight; clean up native view and skip attaching listeners.
      await NativeSurface.unmountNativeView({ surfaceId: this.surfaceId }).catch(() => undefined);
      return result.resolvedPlacement;
    }

    this.resolvedPlacement = result.resolvedPlacement;

    const scheduleSync = () => {
      if (this.rafPending || !this.mounted) return;
      this.rafPending = true;
      requestAnimationFrame(() => {
        this.rafPending = false;
        void this.syncGeometry();
      });
    };

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(scheduleSync);
      this.resizeObserver.observe(this.element);
    }

    this.scrollTarget = this.options.scrollContainer ?? window;
    this.onScrollBound = scheduleSync;
    this.scrollTarget.addEventListener('scroll', scheduleSync, { passive: true });
    if (this.scrollTarget !== window) window.addEventListener('scroll', scheduleSync, { passive: true });
    window.addEventListener('resize', scheduleSync, { passive: true });

    return result.resolvedPlacement;
  }

  /** Hide a native overlay behind HTML dialogs without destroying its state. */
  public async setVisible(visible: boolean): Promise<void> {
    this.visible = visible;
    await this.syncGeometry();
  }

  public async syncGeometry(): Promise<void> {
    if (!this.mounted || !Capacitor.isNativePlatform()) return;
    const rect = this.readRect(this.element);
    const clipRect = this.options.scrollContainer ? this.readRect(this.options.scrollContainer) : undefined;
    const visible =
      this.visible && rect.width > 0 && rect.height > 0 && rect.y + rect.height > 0 && rect.y < window.innerHeight;
    await NativeSurface.updateNativeView({
      surfaceId: this.surfaceId,
      rect,
      documentRect:
        this.options.placement === 'underlay' && !this.options.scrollContainer
          ? { ...rect, x: rect.x + window.scrollX, y: rect.y + window.scrollY }
          : undefined,
      clipRect,
      visible,
    });
  }

  public async unmount(): Promise<void> {
    if (!this.mounted) return;
    this.mounted = false;
    this.resolvedPlacement = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.scrollTarget && this.onScrollBound) {
      this.scrollTarget.removeEventListener('scroll', this.onScrollBound);
      window.removeEventListener('scroll', this.onScrollBound);
      window.removeEventListener('resize', this.onScrollBound);
    }
    if (Capacitor.isNativePlatform()) {
      await NativeSurface.unmountNativeView({ surfaceId: this.surfaceId }).catch(() => undefined);
    }
  }

  private readRect(el: HTMLElement): Rect {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }
}
