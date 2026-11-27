/**
 * The canvas a WebGPU app gets: getContext("webgpu") works and, as in a browser
 * for a canvas in WebGPU mode, "webgl2" returns null. XR content renders into
 * layers; the context only serves frames outside a session, into a plain texture.
 */
import { createHeadlessCanvas, type HeadlessCanvas } from "@kirknock/node-openxr-core/platform/headless-canvas.js";
import { GPU_TEXTURE_USAGE_COPY_SRC, GPU_TEXTURE_USAGE_RENDER_ATTACHMENT, type GpuDevice, type GpuTexture } from "./native/dawn.js";


export function createWebGpuCanvas(width: number, height: number): HeadlessCanvas {
  let device: GpuDevice | null = null;
  let format = "rgba8unorm";
  let texture: GpuTexture | null = null;
  const canvas = createHeadlessCanvas(width, height, (type) => (type === "webgpu" ? context : null));
  const context = {
    canvas,
    configure(config: { device: GpuDevice; format: string }): void {
      device = config.device;
      format = config.format;
      texture = null;
    },
    unconfigure(): void {
      device = null;
      texture = null;
    },
    getCurrentTexture(): GpuTexture {
      if (device === null) throw new DOMException("getCurrentTexture before configure", "InvalidStateError");
      texture ??= device.createTexture({
        size: [width, height, 1],
        format,
        usage: GPU_TEXTURE_USAGE_RENDER_ATTACHMENT | GPU_TEXTURE_USAGE_COPY_SRC,
      });
      return texture;
    },
  };
  return canvas;
}
