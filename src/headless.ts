/**
 * startHeadlessWebGPU(): WebGPU for Babylon.js without an OpenXR session, the
 * counterpart of startNodeXRWebGPU() for tests, CI, tools and loading screens.
 * Dawn (the patched dawn.node) on its own Vulkan device, the platform's browser
 * environment, the WebGPU canvas and the Babylon bridges, and readPixels()
 * of what the canvas shows.
 *
 * Unlike the XR session's single device (dawn.ts installNavigatorGpu), every
 * requestAdapter() gets a fresh Dawn adapter and requestDevice() creates a
 * device: a Dawn adapter makes one device only, and each Babylon
 * WebGPUEngine destroys its device when disposed, so re-creating an engine
 * needs a new one.
 */
import { installBrowserEnvironment, type AppCanvas } from "@kirknock/node-openxr-core/platform/browser-env.js";
import type { XrEnv } from "@kirknock/node-openxr-core/config/xr-env.js";
import { installWebGpuBabylonBridges } from "./babylon-bridges.js";
import { createWebGpuCanvas } from "./canvas.js";
import { guardBindGroups } from "./dawn.js";
import { GPU_BUFFER_USAGE_COPY_DST, GPU_BUFFER_USAGE_MAP_READ, GPU_MAP_MODE_READ, loadDawnNode } from "./native/dawn.js";

/** The canvas's texture format: RGBA, so readPixels() needs no swizzle. */
const FORMAT = "rgba8unorm";

export interface HeadlessWebGpu {
  /** The app's canvas: pass it to `new WebGPUEngine(canvas)`. */
  canvas: AppCanvas;
  /** What the canvas shows at the page size (width x height), RGBA8 rows top first; call after a frame rendered. */
  readPixels(): Promise<Uint8Array>;
}

type DawnAdapter = {
  features: Iterable<string>;
  limits: unknown;
  info: unknown;
  requestDevice(descriptor?: unknown): Promise<{ features: Iterable<string> } | null>;
};

/** A plain navigator.gpu over Dawn, an adapter per request (see the module comment). */
function installHeadlessNavigatorGpu(): void {
  const dawn = loadDawnNode();
  Object.assign(globalThis, dawn.globals);
  const gpu = dawn.create([]) as unknown as { wgslLanguageFeatures?: unknown; requestAdapter(options?: unknown): Promise<DawnAdapter | null> };
  const requestAdapter = async (options?: Record<string, unknown>) => {
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance", ...options });
    if (adapter === null) return null;
    return {
      // Babylon expects the browser's Set-like GPUSupportedFeatures; dawn.node's is only iterable.
      features: new Set(adapter.features),
      limits: adapter.limits,
      info: adapter.info,
      isFallbackAdapter: false,
      async requestDevice(descriptor?: unknown) {
        const device = await adapter.requestDevice(descriptor);
        if (device !== null) {
          Object.defineProperty(device, "features", { value: new Set(device.features) });
          guardBindGroups(device);
        }
        return device;
      },
    };
  };
  const navigator = (globalThis as unknown as { navigator: Record<string, unknown> }).navigator;
  navigator.gpu = {
    wgslLanguageFeatures: gpu.wgslLanguageFeatures,
    requestAdapter,
    getPreferredCanvasFormat: () => FORMAT,
  };
}

type Device = {
  createBuffer(descriptor: { size: number; usage: number }): Buffer;
  createCommandEncoder(): {
    copyTextureToBuffer(source: { texture: unknown }, destination: { buffer: Buffer; bytesPerRow: number; rowsPerImage: number }, size: number[]): void;
    finish(): unknown;
  };
  queue: { submit(buffers: unknown[]): void };
};
type Buffer = { mapAsync(mode: number): Promise<void>; getMappedRange(): ArrayBuffer; unmap(): void; destroy(): void };

/**
 * The WebGPU page: browser environment, navigator.gpu, canvas, bridges.
 * `device()` names the device to read back with, normally the app engine's
 * (Babylon: `engine._device`); its canvas context must have been configured.
 */
export async function startHeadlessWebGPU(width: number, height: number, device: () => unknown, env: XrEnv): Promise<HeadlessWebGpu> {
  installHeadlessNavigatorGpu();
  const canvas = await installBrowserEnvironment(width, height, () => createWebGpuCanvas(width, height), env);
  await installWebGpuBabylonBridges();
  const context = (canvas as unknown as { getContext(type: string): { getCurrentTexture(): { format: string; width: number; height: number } } }).getContext("webgpu");
  return {
    canvas,
    async readPixels() {
      const gpuDevice = device() as Device;
      const texture = context.getCurrentTexture();
      // The canvas texture is the canvas's size, which a page may change (setHardwareScalingLevel).
      const [tw, th] = [texture.width, texture.height];
      const bytesPerRow = Math.ceil((tw * 4) / 256) * 256;
      const buffer = gpuDevice.createBuffer({ size: bytesPerRow * th, usage: GPU_BUFFER_USAGE_COPY_DST | GPU_BUFFER_USAGE_MAP_READ });
      const encoder = gpuDevice.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow, rowsPerImage: th }, [tw, th, 1]);
      gpuDevice.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPU_MAP_MODE_READ);
      const mapped = new Uint8Array(buffer.getMappedRange());
      let out: Uint8Array = new Uint8Array(tw * th * 4);
      for (let y = 0; y < th; y++) out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + tw * 4), y * tw * 4);
      buffer.unmap();
      buffer.destroy();
      if (texture.format.startsWith("bgra")) {
        for (let i = 0; i < out.length; i += 4) [out[i], out[i + 2]] = [out[i + 2], out[i]];
      }
      if (tw !== width || th !== height) out = scaleBilinear(out, tw, th, width, height);
      return out;
    },
  };
}

/**
 * What the page shows of a canvas whose size differs from its page size: the
 * canvas scaled to it, bilinear as a browser draws it (at 2:1 each pixel is
 * the mean of a 2x2 block).
 */
function scaleBilinear(src: Uint8Array, sw: number, sh: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(sh - 1, Math.max(0, ((y + 0.5) * sh) / h - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(sw - 1, Math.max(0, ((x + 0.5) * sw) / w - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      for (let c = 0; c < 4; c++) {
        const top = src[(y0 * sw + x0) * 4 + c]! * (1 - tx) + src[(y0 * sw + x1) * 4 + c]! * tx;
        const bottom = src[(y1 * sw + x0) * 4 + c]! * (1 - tx) + src[(y1 * sw + x1) * 4 + c]! * tx;
        out[(y * w + x) * 4 + c] = Math.round(top * (1 - ty) + bottom * ty);
      }
    }
  }
  return out;
}
