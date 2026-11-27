/**
 * The WebGPU graphics of an OpenXR session (xr/session-graphics.ts in @kirknock/node-openxr-core):
 * Dawn's device created through OpenXR, and the swapchain's images wrapped as
 * GPUTextures on it.
 */
import { logger } from "@kirknock/node-openxr-core/log.js";
import type { SessionContext, SessionGraphics } from "@kirknock/node-openxr-core/xr/session-graphics.js";
import type { DawnXr, GpuAdapter, GpuDevice, GpuTexture } from "./dawn.js";
import { createVulkanSession, VULKAN_ENABLE2 } from "./vulkan-graphics.js";
import { VkStereoSwapchain } from "./vk-swapchains.js";

const webgpuLog = logger("webgpu");

export class WebGpuSessionGraphics implements SessionGraphics<GpuTexture> {
  readonly extensions = [VULKAN_ENABLE2];
  readonly finishStage = "gpuFinish";
  gpu!: { wgslLanguageFeatures?: unknown };
  adapter!: GpuAdapter;
  device!: GpuDevice;
  dawnXr!: DawnXr;
  swapchains: VkStereoSwapchain | null = null;

  constructor(private readonly options: { validate: boolean; readable: boolean }) {}

  async createSession(context: SessionContext): Promise<unknown> {
    const vulkan = await createVulkanSession(context, { validate: this.options.validate, allFeatures: true });
    this.gpu = vulkan.gpu;
    this.adapter = vulkan.adapter;
    this.device = vulkan.device;
    this.dawnXr = vulkan.dawnXr;
    this.device.onuncapturederror = (event: { error: { message: string } }): void => {
      webgpuLog.error(`uncaptured WebGPU error: ${event.error.message}`);
    };
    return vulkan.session;
  }

  createSwapchains({ xr, bootstrap }: SessionContext, session: unknown, eyeCount: number, width: number, height: number): VkStereoSwapchain {
    this.swapchains = new VkStereoSwapchain(xr, bootstrap, session, this.dawnXr, this.device, eyeCount, width, height, this.options.readable);
    return this.swapchains;
  }

  /** Babylon has submitted by now; this keeps Dawn's async runner ticking, so finished work is cleaned up. */
  finishRendering(): void {
    void this.device.queue.onSubmittedWorkDone();
  }

  destroy(): void {
    this.device.destroy();
  }
}
