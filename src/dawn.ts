/**
 * navigator.gpu over the patched dawn.node. WebGPU has one device here: the one
 * OpenXR created before the app started, the only one its swapchain images work
 * on. So the adapter's requestDevice() answers with it, whatever is asked for;
 * it was created with all the adapter's features to cover any request.
 */
import { loadDawnNode, type GpuAdapter, type GpuDevice } from "./native/dawn.js";

export function installNavigatorGpu(gpu: { wgslLanguageFeatures?: unknown }, adapter: GpuAdapter, device: GpuDevice, format: string): void {
  const dawn = loadDawnNode();
  Object.assign(globalThis, dawn.globals);
  // Babylon expects the browser's Set-like GPUSupportedFeatures; dawn.node's is only iterable.
  const features = new Set(adapter.features);
  Object.defineProperty(device, "features", { value: new Set((device as unknown as { features: Iterable<string> }).features) });
  // A lost device can't be replaced: the swapchain belongs to it. Without this,
  // Babylon "restores" onto the same dead device, again and again.
  let lost = false;
  void device.lost.then(() => {
    lost = true;
  });
  const xrAdapter = {
    features,
    limits: adapter.limits,
    info: adapter.info,
    isFallbackAdapter: false,
    requestDevice: () => (lost ? Promise.reject(new Error("the OpenXR session's WebGPU device is lost")) : Promise.resolve(device)),
  };
  const navigator = (globalThis as unknown as { navigator: Record<string, unknown> }).navigator;
  navigator.gpu = {
    wgslLanguageFeatures: gpu.wgslLanguageFeatures,
    requestAdapter: () => Promise.resolve(xrAdapter),
    getPreferredCanvasFormat: () => format,
  };
}
