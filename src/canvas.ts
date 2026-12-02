/**
 * The canvas a WebGPU app gets: getContext("webgpu") works and, as in a browser
 * for a canvas in WebGPU mode, "webgl2" returns null. XR content renders into
 * layers; the context only serves frames outside a session, into a plain texture.
 *
 * The texture is the canvas's current size, as a browser's canvas texture
 * follows canvas.width/height: Babylon's setHardwareScalingLevel(0.5) makes
 * the canvas twice the page size and its depth attachment with it, and a
 * texture kept at the starting size made every pass invalid.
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
      const size = [Math.max(1, Math.floor(canvas.width)), Math.max(1, Math.floor(canvas.height))];
      if (texture !== null && (texture.width !== size[0] || texture.height !== size[1])) {
        texture.destroy();
        texture = null;
      }
      texture ??= device.createTexture({
        size: [size[0], size[1], 1],
        format,
        usage: GPU_TEXTURE_USAGE_RENDER_ATTACHMENT | GPU_TEXTURE_USAGE_COPY_SRC,
      });
      return texture;
    },
  };
  return canvas;
}
