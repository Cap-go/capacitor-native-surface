import { afterEach, expect, it, vi } from 'vitest';
import { NativeViewController } from './native-view-controller';
import { NativeSurface } from './plugin';

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock('./plugin', () => ({
  NativeSurface: {
    mountNativeView: vi.fn().mockResolvedValue({ resolvedPlacement: 'underlay' }),
    updateNativeView: vi.fn(),
    unmountNativeView: vi.fn().mockResolvedValue(undefined),
  },
}));

afterEach(() => vi.unstubAllGlobals());

it('keeps the document position stable when the page moves under a native card', async () => {
  const page = Object.assign(new EventTarget(), { scrollX: 0, scrollY: 400, innerHeight: 800 });
  vi.stubGlobal('window', page);
  const el = { getBoundingClientRect: () => ({ left: 20, top: 600 - page.scrollY, width: 300, height: 130 }) };
  const host = new NativeViewController(el as HTMLElement, { viewType: 'demo-native-glass', placement: 'underlay' });
  await host.mount();
  for (const y of [400, 660, 200]) {
    page.scrollY = y;
    await host.syncGeometry();
    expect(NativeSurface.updateNativeView).toHaveBeenLastCalledWith(
      expect.objectContaining({
        documentRect: { x: 20, y: 600, width: 300, height: 130 },
        visible: true,
      }),
    );
  }
  await host.unmount();
});
