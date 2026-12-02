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
  guardBindGroups(device);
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

/**
 * A device's createBindGroup checks each entry's resource first, as a browser's
 * WebIDL binding does: Chrome throws a TypeError for a missing resource, but
 * dawn.node aborted the process ("FATAL ERROR: Error::New
 * napi_get_last_error_info"). Babylon passes one when a material leaves a
 * texture unbound (it logs "Texture ... not found in the material context").
 */
export function guardBindGroups(device: object): void {
  const target = device as { createBindGroup(descriptor: { entries?: Iterable<{ binding?: number; resource?: unknown }> }): unknown; __bindGroupsGuarded?: boolean };
  if (target.__bindGroupsGuarded === true) return;
  const createBindGroup = target.createBindGroup.bind(target);
  target.createBindGroup = (descriptor) => {
    for (const entry of descriptor?.entries ?? []) {
      const resource = entry?.resource as { buffer?: unknown } | null | undefined;
      const missing = resource === null || typeof resource !== "object" ? "resource" : "buffer" in resource && (resource.buffer === null || resource.buffer === undefined) ? "buffer" : null;
      if (missing !== null) {
        throw new TypeError(`Failed to execute 'createBindGroup' on 'GPUDevice': Failed to read the '${missing}' property of the entry for binding ${entry?.binding}: Required member is undefined.`);
      }
    }
    return createBindGroup(descriptor);
  };
  Object.defineProperty(target, "__bindGroupsGuarded", { value: true });
}
