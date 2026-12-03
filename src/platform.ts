/**
 * startNodeXRWebGPU(), the counterpart of startNodeXR(): the same platform
 * around a Vulkan session, with WebGPU rendering straight into the swapchain's
 * images. Behind a dynamic import, so a WebGL run never loads dawn.node.
 */
import type { XrEnv } from "@kirknock/node-openxr-core/config/xr-env.js";
import { createWebGpuCanvas } from "./canvas.js";
import { installNavigatorGpu } from "./dawn.js";
import { installWebGpuBabylonBridges } from "./babylon-bridges.js";
import type { GpuDevice, GpuTexture } from "./native/dawn.js";
import { WebGpuSessionGraphics } from "./native/session-graphics.js";
import { installWebGpuLayers } from "./xr/install.js";
import type { FrameTarget } from "./xr/frame-target.js";
import { installBrowserEnvironment } from "@kirknock/node-openxr-core/platform/browser-env.js";
import { startPlatform, type NodeXrPlatform } from "@kirknock/node-openxr-core/platform/node-xr.js";
import { OpenXrSession } from "@kirknock/node-openxr-core/xr/session.js";

export interface WebGpuInternals {
  session: OpenXrSession<GpuTexture>;
  device: GpuDevice;
  format: string;
  /** Called after each rendered frame with the acquired image (2 array layers), not yet released. */
  onFrameRendered?: (frame: number, texture: GpuTexture, width: number, height: number) => void;
}

/** `readable`: swapchain images may be copied out, for pixel checks in tests. */
export async function startNodeXRWebGPU(
  options: { applicationName?: string; passthrough?: boolean; readable?: boolean; env: XrEnv },
): Promise<NodeXrPlatform<WebGpuInternals>> {
  return startPlatform<GpuTexture, WebGpuInternals>(options, async (profile, timing, applicationName, iwerDevice, env) => {
    const graphics = new WebGpuSessionGraphics({ validate: env.webgpuValidate, readable: options.readable === true });
    const session = new OpenXrSession<GpuTexture>(profile, timing, graphics, env);
    // Starts opaque; run() switches to see-through if the app enters immersive-ar.
    await session.init(applicationName, { seeThrough: false });
    const swapchain = graphics.swapchains!;
    const { width, height, eyeCount, format } = swapchain;

    const target: FrameTarget = { device: graphics.device, format, width, height, eyeCount, colorTexture: null };
    installWebGpuLayers(iwerDevice, target);
    const canvas = await installBrowserEnvironment(width * eyeCount, height, () => createWebGpuCanvas(width * eyeCount, height), env);
    installNavigatorGpu(graphics.gpu, graphics.adapter, graphics.device, format);
    await installWebGpuBabylonBridges();

    const internals: WebGpuInternals = { session, device: graphics.device, format };
    return {
      session,
      canvas,
      internals,
      description: `WebGPU, swapchain ${width}x${height} x ${eyeCount} layers (${format})`,
      lastSample: "",
      prepare: () => Promise.resolve(),
      describe(report) {
        const { vendor, description, device } = graphics.adapter.info;
        report.gl = { platform: "vulkan", vendor, renderer: description || device, version: "WebGPU (Dawn)", software: false };
      },
      beginFrame([texture]) {
        target.colorTexture = texture;
      },
      endFrame(frame, [texture]) {
        internals.onFrameRendered?.(frame, texture, width, height);
        target.colorTexture = null;
      },
      shutdown() {
        target.colorTexture = null;
      },
    };
  });
}
