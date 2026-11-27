/** XRGPUSubImage of the WebXR/WebGPU binding: one eye's array layer of this frame's image. */
import type { GpuTexture } from "../native/dawn.js";

export class XRGPUSubImage {
  readonly imageIndex = 0;
  readonly viewport: { x: number; y: number; width: number; height: number };

  constructor(
    readonly colorTexture: GpuTexture,
    readonly depthStencilTexture: GpuTexture | null,
    private readonly layer: number,
    width: number,
    height: number,
  ) {
    this.viewport = { x: 0, y: 0, width, height };
  }

  getViewDescriptor(): { dimension: string; baseArrayLayer: number; arrayLayerCount: number; mipLevelCount: number } {
    return { dimension: "2d", baseArrayLayer: this.layer, arrayLayerCount: 1, mipLevelCount: 1 };
  }
}
