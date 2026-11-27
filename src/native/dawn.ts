/**
 * Loads the patched dawn.node (@kirknock/node-openxr-dawn): Dawn's WebGPU for
 * Node plus the `xr` export that renders into OpenXR swapchain images without
 * a copy (third_party/dawn/patches in the node-openxr-dawn repository).
 *
 * Only what the WebGPU path calls is typed here: the project has no WebGPU
 * type package, and the app's Babylon brings its own.
 */
import { createRequire } from "node:module";

export const GPU_TEXTURE_USAGE_RENDER_ATTACHMENT = 0x10;
export const GPU_TEXTURE_USAGE_COPY_SRC = 0x1;
export const GPU_BUFFER_USAGE_MAP_READ = 0x1;
export const GPU_MAP_MODE_READ = 0x1;
export const GPU_BUFFER_USAGE_UNIFORM = 0x40;
export const GPU_BUFFER_USAGE_COPY_DST = 0x8;
export const GPU_SHADER_STAGE_VERTEX = 0x1;
export const GPU_SHADER_STAGE_FRAGMENT = 0x2;

export type GpuColor = { r: number; g: number; b: number; a: number };

export interface GpuTextureView {
  readonly label: string;
}

export interface GpuTexture {
  readonly width: number;
  readonly height: number;
  readonly usage: number;
  readonly format: string;
  createView(descriptor?: { dimension?: string; baseArrayLayer?: number; arrayLayerCount?: number }): GpuTextureView;
  destroy(): void;
}

export interface GpuBuffer {
  mapAsync(mode: number): Promise<undefined>;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

export interface GpuRenderPass {
  setViewport(x: number, y: number, width: number, height: number, minDepth: number, maxDepth: number): void;
  setScissorRect(x: number, y: number, width: number, height: number): void;
  setPipeline(pipeline: unknown): void;
  setBindGroup(index: number, bindGroup: unknown, dynamicOffsets?: number[]): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number): void;
  end(): void;
}

export interface GpuCommandEncoder {
  beginRenderPass(descriptor: {
    colorAttachments: Array<{ view: GpuTextureView; loadOp: string; storeOp: string; clearValue?: GpuColor }>;
  }): GpuRenderPass;
  copyTextureToBuffer(
    source: { texture: GpuTexture; origin?: { x?: number; y?: number; z?: number } },
    destination: { buffer: GpuBuffer; offset?: number; bytesPerRow: number },
    size: { width: number; height: number },
  ): void;
  finish(): unknown;
}

export interface GpuQueue {
  submit(commandBuffers: unknown[]): void;
  writeBuffer(buffer: GpuBuffer, offset: number, data: ArrayBufferView): void;
  onSubmittedWorkDone(): Promise<undefined>;
}

export interface GpuDevice {
  readonly queue: GpuQueue;
  readonly lost: Promise<{ reason: string; message: string }>;
  createBuffer(descriptor: { size: number; usage: number }): GpuBuffer;
  createShaderModule(descriptor: { code: string }): unknown;
  createBindGroupLayout(descriptor: unknown): unknown;
  createPipelineLayout(descriptor: { bindGroupLayouts: unknown[] }): unknown;
  createBindGroup(descriptor: unknown): unknown;
  createRenderPipeline(descriptor: unknown): unknown;
  createCommandEncoder(): GpuCommandEncoder;
  addEventListener(type: "uncapturederror", listener: (event: { error: { message: string } }) => void): void;
  onuncapturederror: ((event: { error: { message: string } }) => void) | null;
  createTexture(descriptor: { size: number[]; format: string; usage: number }): GpuTexture;
  destroy(): void;
}

export interface GpuAdapter {
  readonly info: { vendor: string; device: string; description: string };
  readonly features: Iterable<string>;
  readonly limits: unknown;
  requestDevice(descriptor?: { requiredFeatures?: string[] }): Promise<GpuDevice>;
}

export interface Gpu {
  readonly wgslLanguageFeatures?: unknown;
  requestAdapter(options?: { forceFallbackAdapter?: boolean }): Promise<GpuAdapter | null>;
}

/** The fields of XrGraphicsBindingVulkan2KHR. */
export interface VulkanDeviceHandles {
  instance: bigint;
  physicalDevice: bigint;
  device: bigint;
  queueFamilyIndex: number;
  queueIndex: number;
}

export interface DawnXr {
  /** Vulkan objects are created through OpenXR from now on: call before create(). */
  setBridge(xrInstance: bigint, xrSystemId: bigint): void;
  deviceHandles(device: GpuDevice): VulkanDeviceHandles;
  /** A GPUTexture on this very VkImage, assumed in COLOR_ATTACHMENT_OPTIMAL. */
  wrapSwapchainImage(
    device: GpuDevice,
    vkImage: bigint,
    descriptor: { width: number; height: number; layers: number; format: string; usage: number },
  ): GpuTexture;
  /** Back to COLOR_ATTACHMENT_OPTIMAL + submit. False if the submit failed. */
  finishSwapchainImage(device: GpuDevice, texture: GpuTexture): boolean;
  /** The VkImage behind a wrapped texture. */
  swapchainImageHandle(texture: GpuTexture): bigint;
}

export interface DawnNode {
  /** `flags`: key=value, e.g. validate=1 for the Vulkan validation layers. */
  create(flags: string[]): Gpu;
  /** WebGPU's global classes and constants (GPUTextureUsage, ...). */
  globals: Record<string, unknown>;
  xr: DawnXr;
}

/**
 * The GPU object owns Dawn's instance, and devices do not keep it alive:
 * collecting it crashes the next event processing. So it lives as long as the process.
 */
const retainedGpus: Gpu[] = [];

export function loadDawnNode(): DawnNode {
  // @kirknock/node-openxr-dawn ships the Linux x64 (glibc) build; its os/cpu/libc fields keep npm from installing it elsewhere.
  const name = "@kirknock/node-openxr-dawn";
  let dawn: DawnNode;
  try {
    dawn = createRequire(import.meta.url)(name) as DawnNode;
  } catch (err) {
    throw new Error(`patched dawn.node not available from ${name}: install ${name} (Linux x64, glibc only) (${err instanceof Error ? err.message : String(err)})`, { cause: err });
  }
  if (dawn.xr === undefined) throw new Error(`${name} is not the patched dawn.node: it has no "xr" export`);
  return {
    xr: dawn.xr,
    globals: dawn.globals,
    create(flags) {
      const gpu = dawn.create(flags);
      retainedGpus.push(gpu);
      return gpu;
    },
  };
}
