import { registerPlugin } from '@capacitor/core';

import type { NativeSurfacePlugin } from './definitions';

export const NativeSurface = registerPlugin<NativeSurfacePlugin>('NativeSurface', {
  web: () => import('./web').then((m) => new m.NativeSurfaceWeb()),
});
