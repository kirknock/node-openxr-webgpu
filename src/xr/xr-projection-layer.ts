/** XRProjectionLayer of the WebXR Layers API, on the session's swapchain. */
import { GPU_TEXTURE_USAGE_RENDER_ATTACHMENT, type GpuTexture } from "../native/dawn.js";
import type { FrameTarget } from "./frame-target.js";


export class XRProjectionLayer {
  readonly textureWidth: number;
  readonly textureHeight: number;
  readonly textureArrayLength: number;
  readonly ignoreDepthValues = false;
  fixedFoveation: number | null = null;
  /** Depth is the app's own, per layer: the runtime gets colour only. */
  readonly depthStencilTexture: GpuTexture | null;

  constructor(
    readonly target: FrameTarget,
    init: { depthStencilFormat?: string },
  ) {
    this.textureWidth = target.width;
    this.textureHeight = target.height;
    this.textureArrayLength = target.eyeCount;
    this.depthStencilTexture =
      init.depthStencilFormat === undefined
        ? null
        : target.device.createTexture({
            size: [target.width, target.height, target.eyeCount],
            format: init.depthStencilFormat,
            usage: GPU_TEXTURE_USAGE_RENDER_ATTACHMENT,
          });
  }
}
