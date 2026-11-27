/**
 * The Vulkan side of an OpenXR session for WebGPU (XR_KHR_vulkan_enable2):
 * Dawn's instance and device are created through OpenXR, so the session's
 * swapchain images live on the device WebGPU renders with. That is what makes
 * the path zero-copy.
 *
 *   xrCreateInstance -> xrGetSystem -> graphics requirements
 *   -> Dawn device (via xrCreateVulkanInstanceKHR / xrCreateVulkanDeviceKHR)
 *   -> xrCreateSession with XrGraphicsBindingVulkan2KHR on Dawn's handles
 */
import koffi from "koffi";
import * as gen from "@kirknock/node-openxr-core/xr/generated/xr-abi.gen.js";
import { resolveXrFunction } from "@kirknock/node-openxr-core/xr/xr-loader.js";
import { createBoundSession, queryGraphicsRequirements, type SessionContext } from "@kirknock/node-openxr-core/xr/session-graphics.js";
import { logger } from "@kirknock/node-openxr-core/log.js";
import { loadDawnNode, type DawnXr, type GpuAdapter, type GpuDevice, type VulkanDeviceHandles } from "./dawn.js";

const webgpuLog = logger("webgpu");

export const VULKAN_ENABLE2 = "XR_KHR_vulkan_enable2";

export interface VulkanSession {
  session: unknown;
  gpu: { wgslLanguageFeatures?: unknown };
  adapter: GpuAdapter;
  device: GpuDevice;
  dawnXr: DawnXr;
  handles: VulkanDeviceHandles;
}

/**
 * `validate`: runs Dawn with the Vulkan validation layers, if they are
 * installed. `allFeatures`: the device gets everything the adapter
 * offers, for content that asks for its features only later (Babylon).
 */
export async function createVulkanSession(
  context: SessionContext,
  options: { validate?: boolean; allFeatures?: boolean } = {},
): Promise<VulkanSession> {
  const { xr, bootstrap, systemId } = context;
  // Spec requirement: query the requirements before creating Vulkan objects.
  const getRequirements = resolveXrFunction(
    bootstrap,
    xr.raw,
    "xrGetVulkanGraphicsRequirements2KHR",
    "int32_t xrGetVulkanGraphicsRequirements2KHR(void *instance, uint64_t systemId, _Inout_ XrGraphicsRequirementsVulkan2KHR *graphicsRequirements)",
  );
  const range = queryGraphicsRequirements(getRequirements, context, gen.XR_TYPE_GRAPHICS_REQUIREMENTS_VULKAN2_KHR, "xrGetVulkanGraphicsRequirements2KHR");
  webgpuLog.info(`runtime Vulkan requirements: ${range}`);

  const dawn = loadDawnNode();
  dawn.xr.setBridge(koffi.address(xr.raw), BigInt(systemId));
  const gpu = dawn.create(options.validate === true ? ["validate=1"] : []);
  const adapter = await gpu.requestAdapter();
  if (adapter === null) throw new Error("Dawn found no adapter on the device OpenXR selected");
  const device = await adapter.requestDevice(options.allFeatures === true ? { requiredFeatures: [...adapter.features] } : undefined);
  const handles = dawn.xr.deviceHandles(device);
  webgpuLog.info(`Dawn device on OpenXR's Vulkan device: ${adapter.info.vendor} ${adapter.info.description || adapter.info.device}`);

  const session = createBoundSession(
    context,
    "XrGraphicsBindingVulkan2KHR",
    { type: gen.XR_TYPE_GRAPHICS_BINDING_VULKAN2_KHR, next: null, ...handles },
    "xrCreateSession(Vulkan)",
  );
  webgpuLog.info("session created (Vulkan binding accepted)");

  return { session, gpu, adapter, device, dawnXr: dawn.xr, handles };
}
