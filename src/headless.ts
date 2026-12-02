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
import { installWebGpuBabylonBridges } from "./babylon-bridges.js";
import { createWebGpuCanvas } from "./canvas.js";
import { GPU_BUFFER_USAGE_COPY_DST, GPU_BUFFER_USAGE_MAP_READ, GPU_MAP_MODE_READ, loadDawnNode } from "./native/dawn.js";

/** The canvas's texture format: RGBA, so readPixels() needs no swizzle. */
const FORMAT = "rgba8unorm";

export interface HeadlessWebGpu {
  /** The app's canvas: pass it to `new WebGPUEngine(canvas)`. */
  canvas: AppCanvas;
  /** What the canvas shows, RGBA8 rows top first; call after a frame rendered. */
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
        if (device !== null) Object.defineProperty(device, "features", { value: new Set(device.features) });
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
export async function startHeadlessWebGPU(width: number, height: number, device: () => unknown): Promise<HeadlessWebGpu> {
  installHeadlessNavigatorGpu();
  const canvas = await installBrowserEnvironment(width, height, () => createWebGpuCanvas(width, height));
  await installWebGpuBabylonBridges();
  const context = (canvas as unknown as { getContext(type: string): { getCurrentTexture(): { format: string } } }).getContext("webgpu");
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  return {
    canvas,
    async readPixels() {
      const gpuDevice = device() as Device;
      const texture = context.getCurrentTexture();
      const buffer = gpuDevice.createBuffer({ size: bytesPerRow * height, usage: GPU_BUFFER_USAGE_COPY_DST | GPU_BUFFER_USAGE_MAP_READ });
      const encoder = gpuDevice.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow, rowsPerImage: height }, [width, height, 1]);
      gpuDevice.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPU_MAP_MODE_READ);
      const mapped = new Uint8Array(buffer.getMappedRange());
      const out = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
      buffer.unmap();
      buffer.destroy();
      if (texture.format.startsWith("bgra")) {
        for (let i = 0; i < out.length; i += 4) [out[i], out[i + 2]] = [out[i + 2], out[i]];
      }
      return out;
    },
  };
}
