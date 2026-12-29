import { WebPlugin } from '@capacitor/core';

import type {
  ListProducersResult,
  ListViewProvidersResult,
  MountNativeViewOptions,
  MountNativeViewResult,
  NativeSurfacePlugin,
  PluginVersionResult,
  SendSurfaceCommandResult,
  StartSurfaceOptions,
  StartSurfaceResult,
  TransportInfo,
} from './definitions';

export class NativeSurfaceWeb extends WebPlugin implements NativeSurfacePlugin {
  async getPluginVersion(): Promise<PluginVersionResult> {
    return { version: 'web' };
  }

  async getTransportInfo(): Promise<TransportInfo> {
    return {
      port: 0,
      token: 'web-preview',
      platform: 'web',
      supportsHardwareEncode: false,
      supportsSameLayer: false,
    };
  }

  async listProducers(): Promise<ListProducersResult> {
    return { producers: ['demo-metal', 'native-view-canvas'] };
  }

  async listViewProviders(): Promise<ListViewProvidersResult> {
    return { viewProviders: ['demo-native-glass', 'demo-native-popup'] };
  }

  async startSurface(options: StartSurfaceOptions): Promise<StartSurfaceResult> {
    const width = options.width ?? 640;
    const height = options.height ?? 480;
    const stackedAlpha = Boolean(options.alpha);
    return {
      surfaceId: options.surfaceId,
      port: 0,
      token: 'web-preview',
      width,
      height,
      codedHeight: stackedAlpha ? height * 2 : height,
      stackedAlpha,
    };
  }

  async stopSurface(): Promise<void> {
    return;
  }

  async sendSurfaceCommand(): Promise<SendSurfaceCommandResult> {
    return { result: {} };
  }

  async mountNativeView(options: MountNativeViewOptions): Promise<MountNativeViewResult> {
    return {
      surfaceId: options.surfaceId,
      resolvedPlacement: options.placement ?? 'same-layer',
    };
  }

  async tapGlass(): Promise<void> {
    throw this.unimplemented('iOS only');
  }

  async updateNativeView(): Promise<void> {
    return;
  }

  async unmountNativeView(): Promise<void> {
    return;
  }
}
