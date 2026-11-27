/**
 * Zero-copy smoke for the patched dawn.node, without an OpenXR runtime: a
 * VkImage this test creates on Dawn's own device stands in for a swapchain
 * image. The image is linear and host-visible, and it is read back with
 * vkMapMemory rather than through WebGPU, so a matching pixel proves WebGPU
 * rendered into this very memory. The GPUTexture has colour-attachment usage
 * only: any copy into it would be invalid. A second GPUTexture on the same
 * image, as on a later frame, changes the same memory.
 *
 * The image really starts in UNDEFINED, not the COLOR_ATTACHMENT_OPTIMAL that
 * OpenXR guarantees and the wrap assumes; that is harmless on the software
 * rasterizer this runs on, where layouts have no effect.
 *
 * Needs the patched Dawn package (@kirknock/node-openxr-dawn) and any Vulkan device, but no OpenXR runtime.
 */
import koffi from "koffi";
import { loadDawnNode, GPU_TEXTURE_USAGE_RENDER_ATTACHMENT, type GpuColor, type GpuDevice, type GpuTexture } from "../src/native/dawn.js";

const WIDTH = 64;
const HEIGHT = 32;
const VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO = 14;
const VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO = 5;
const VK_IMAGE_TYPE_2D = 1;
const VK_FORMAT_R8G8B8A8_UNORM = 37;
const VK_SAMPLE_COUNT_1_BIT = 1;
const VK_IMAGE_TILING_LINEAR = 1;
const VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT = 0x10;
const VK_IMAGE_ASPECT_COLOR_BIT = 1;
const VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT = 2;
const VK_MEMORY_PROPERTY_HOST_COHERENT_BIT = 4;

function fail(message: string): never {
  console.error(`WEBGPU WRAP SMOKE TEST: FAIL (${message})`);
  process.exit(1);
}

koffi.struct("VkExtent3D", { width: "uint32_t", height: "uint32_t", depth: "uint32_t" });
koffi.struct("VkImageCreateInfo", {
  sType: "uint32_t",
  pNext: "void *",
  flags: "uint32_t",
  imageType: "uint32_t",
  format: "uint32_t",
  extent: "VkExtent3D",
  mipLevels: "uint32_t",
  arrayLayers: "uint32_t",
  samples: "uint32_t",
  tiling: "uint32_t",
  usage: "uint32_t",
  sharingMode: "uint32_t",
  queueFamilyIndexCount: "uint32_t",
  pQueueFamilyIndices: "void *",
  initialLayout: "uint32_t",
});
koffi.struct("VkMemoryRequirements", { size: "uint64_t", alignment: "uint64_t", memoryTypeBits: "uint32_t" });
koffi.struct("VkMemoryAllocateInfo", { sType: "uint32_t", pNext: "void *", allocationSize: "uint64_t", memoryTypeIndex: "uint32_t" });
koffi.struct("VkMemoryType", { propertyFlags: "uint32_t", heapIndex: "uint32_t" });
koffi.struct("VkMemoryHeap", { size: "uint64_t", flags: "uint32_t" });
koffi.struct("VkPhysicalDeviceMemoryProperties", {
  memoryTypeCount: "uint32_t",
  memoryTypes: koffi.array("VkMemoryType", 32),
  memoryHeapCount: "uint32_t",
  memoryHeaps: koffi.array("VkMemoryHeap", 16),
});
koffi.struct("VkImageSubresource", { aspectMask: "uint32_t", mipLevel: "uint32_t", arrayLayer: "uint32_t" });
koffi.struct("VkSubresourceLayout", { offset: "uint64_t", size: "uint64_t", rowPitch: "uint64_t", arrayPitch: "uint64_t", depthPitch: "uint64_t" });

/** Linear, host-visible RGBA8 image on Dawn's device; `read(x, y)` reads its memory directly. */
function createMappedImage(handles: { instance: bigint; physicalDevice: bigint; device: bigint }) {
  const vulkan = koffi.load("libvulkan.so.1");
  const getInstanceProcAddr = vulkan.func("void *vkGetInstanceProcAddr(uint64_t instance, const char *name)") as (i: bigint, n: string) => unknown;
  const fn = (name: string, proto: string): ((...args: unknown[]) => unknown) => {
    const address = getInstanceProcAddr(handles.instance, name);
    if (address === null) fail(`${name} not found`);
    return koffi.decode(address, koffi.proto(proto)) as (...args: unknown[]) => unknown;
  };
  const check = (result: unknown, call: string): void => {
    if (result !== 0) fail(`${call} returned ${String(result)}`);
  };

  const createImage = fn("vkCreateImage", "int32_t vkCreateImage(uint64_t device, const VkImageCreateInfo *info, void *allocator, _Out_ uint64_t *image)");
  const out = [0n];
  check(
    createImage(
      handles.device,
      {
        sType: VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO,
        pNext: null,
        flags: 0,
        imageType: VK_IMAGE_TYPE_2D,
        format: VK_FORMAT_R8G8B8A8_UNORM,
        extent: { width: WIDTH, height: HEIGHT, depth: 1 },
        mipLevels: 1,
        arrayLayers: 1,
        samples: VK_SAMPLE_COUNT_1_BIT,
        tiling: VK_IMAGE_TILING_LINEAR,
        usage: VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT,
        sharingMode: 0,
        queueFamilyIndexCount: 0,
        pQueueFamilyIndices: null,
        initialLayout: 0,
      },
      null,
      out,
    ),
    "vkCreateImage",
  );
  const image = BigInt(out[0]);

  const requirements: Record<string, unknown> = {};
  fn("vkGetImageMemoryRequirements", "void vkGetImageMemoryRequirements(uint64_t device, uint64_t image, _Out_ VkMemoryRequirements *requirements)")(
    handles.device,
    image,
    requirements,
  );
  const properties: Record<string, unknown> = {};
  fn("vkGetPhysicalDeviceMemoryProperties", "void vkGetPhysicalDeviceMemoryProperties(uint64_t physicalDevice, _Out_ VkPhysicalDeviceMemoryProperties *properties)")(
    handles.physicalDevice,
    properties,
  );
  const wanted = VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
  const types = properties.memoryTypes as Array<{ propertyFlags: number }>;
  const typeIndex = types.findIndex((type, i) => (Number(requirements.memoryTypeBits) & (1 << i)) !== 0 && (type.propertyFlags & wanted) === wanted);
  if (typeIndex < 0) fail("no host-visible memory type for a linear image");

  const memoryOut = [0n];
  check(
    fn("vkAllocateMemory", "int32_t vkAllocateMemory(uint64_t device, const VkMemoryAllocateInfo *info, void *allocator, _Out_ uint64_t *memory)")(
      handles.device,
      { sType: VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO, pNext: null, allocationSize: requirements.size, memoryTypeIndex: typeIndex },
      null,
      memoryOut,
    ),
    "vkAllocateMemory",
  );
  const memory = BigInt(memoryOut[0]);
  check(
    fn("vkBindImageMemory", "int32_t vkBindImageMemory(uint64_t device, uint64_t image, uint64_t memory, uint64_t offset)")(handles.device, image, memory, 0n),
    "vkBindImageMemory",
  );

  const layout: Record<string, unknown> = {};
  fn("vkGetImageSubresourceLayout", "void vkGetImageSubresourceLayout(uint64_t device, uint64_t image, const VkImageSubresource *subresource, _Out_ VkSubresourceLayout *layout)")(
    handles.device,
    image,
    { aspectMask: VK_IMAGE_ASPECT_COLOR_BIT, mipLevel: 0, arrayLayer: 0 },
    layout,
  );
  const mappedOut: unknown[] = [null];
  check(
    fn("vkMapMemory", "int32_t vkMapMemory(uint64_t device, uint64_t memory, uint64_t offset, uint64_t size, uint32_t flags, _Out_ void **data)")(
      handles.device,
      memory,
      0n,
      BigInt(requirements.size as number | bigint),
      0,
      mappedOut,
    ),
    "vkMapMemory",
  );
  const base = Number(layout.offset);
  const rowPitch = Number(layout.rowPitch);
  const read = (x: number, y: number): number[] => {
    const bytes = koffi.decode(mappedOut[0], base + y * rowPitch + x * 4, koffi.array("uint8_t", 4, "Array")) as number[];
    return Array.from(bytes);
  };
  return { image, read };
}

function clearTo(device: GpuDevice, texture: GpuTexture, clearValue: GpuColor): void {
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: texture.createView(), loadOp: "clear", storeOp: "store", clearValue }],
  });
  pass.end();
  device.queue.submit([encoder.finish()]);
}

async function main(): Promise<void> {
  const dawn = loadDawnNode();
  const gpu = dawn.create([]);
  // Software rasterizers count as fallback adapters.
  const adapter = (await gpu.requestAdapter()) ?? (await gpu.requestAdapter({ forceFallbackAdapter: true }));
  if (adapter === null) fail("no WebGPU adapter");
  const device = await adapter.requestDevice();
  const errors: string[] = [];
  device.addEventListener("uncapturederror", (event) => errors.push(event.error.message));

  const handles = dawn.xr.deviceHandles(device);
  console.log(`[smoke] adapter: ${adapter.info.description || adapter.info.device}, queue family ${handles.queueFamilyIndex}`);
  if (handles.device === 0n || handles.physicalDevice === 0n || handles.instance === 0n) fail("null Vulkan handles");

  const { image, read } = createMappedImage(handles);
  const descriptor = { width: WIDTH, height: HEIGHT, layers: 1, format: "rgba8unorm", usage: GPU_TEXTURE_USAGE_RENDER_ATTACHMENT };

  const first = dawn.xr.wrapSwapchainImage(device, image, descriptor);
  if (dawn.xr.swapchainImageHandle(first) !== image) fail("wrapped texture is not on the given VkImage");
  if (first.usage !== GPU_TEXTURE_USAGE_RENDER_ATTACHMENT) fail(`usage ${first.usage}, expected colour attachment only`);
  if (first.width !== WIDTH || first.height !== HEIGHT || first.format !== "rgba8unorm") fail("wrapped texture has the wrong shape");

  clearTo(device, first, { r: 0, g: 1, b: 0, a: 1 });
  if (!dawn.xr.finishSwapchainImage(device, first)) fail("finishSwapchainImage failed");
  first.destroy();
  await device.queue.onSubmittedWorkDone();
  const cleared = read(WIDTH >> 1, HEIGHT >> 1);
  console.log(`[smoke] image memory after the render pass: ${cleared.join(",")}`);
  if (cleared[0] !== 0 || cleared[1] !== 255 || cleared[2] !== 0 || cleared[3] !== 255) {
    fail(`render pass did not reach the image memory (${cleared.join(",")})`);
  }

  // A later frame: a new GPUTexture on the same image.
  const second = dawn.xr.wrapSwapchainImage(device, image, descriptor);
  clearTo(device, second, { r: 1, g: 0, b: 0, a: 1 });
  if (!dawn.xr.finishSwapchainImage(device, second)) fail("finishSwapchainImage failed on the second frame");
  second.destroy();
  await device.queue.onSubmittedWorkDone();
  const later = read(0, HEIGHT - 1);
  console.log(`[smoke] image memory after a later frame: ${later.join(",")}`);
  if (later[0] !== 255 || later[1] !== 0 || later[2] !== 0 || later[3] !== 255) {
    fail(`a second GPUTexture did not reach the same memory (${later.join(",")})`);
  }

  if (errors.length > 0) fail(`WebGPU errors: ${errors.join(" | ")}`);
  console.log("WEBGPU WRAP SMOKE TEST: PASS (rendered into the given VkImage's own memory)");
  process.exit(0);
}

main().catch((err: unknown) => fail(String(err)));
