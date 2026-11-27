/**
 * One OpenXR swapchain with an array layer per eye (W x H x eyeCount) whose
 * VkImages are used directly as WebGPU textures: colour-attachment usage only,
 * so a copy into the image is not even valid (`readable` adds copying out, for
 * pixel checks). Each frame wraps the acquired image in a new GPUTexture, the
 * way WebGPU hands out a canvas's current texture.
 *
 * Layers rather than side by side because WebGPU content renders each eye in its
 * own pass, and a pass that clears wipes its whole attachment: the attachment
 * here is that eye's layer, never the other eye.
 */
import * as gen from "@kirknock/node-openxr-core/xr/generated/xr-abi.gen.js";
import { resolveXrFunction, type LoaderBootstrap, type XrHandle } from "@kirknock/node-openxr-core/xr/xr-loader.js";
import {
  acquireSwapchainImage,
  createSwapchain,
  destroySwapchains,
  enumerateSwapchainFormats,
  enumerateSwapchainImages,
  releaseSwapchainImage,
} from "@kirknock/node-openxr-core/xr/swapchain.js";
import type { EyeSubImage, SessionSwapchains } from "@kirknock/node-openxr-core/xr/session-graphics.js";
import { logger } from "@kirknock/node-openxr-core/log.js";
import { GPU_TEXTURE_USAGE_COPY_SRC, GPU_TEXTURE_USAGE_RENDER_ATTACHMENT, type DawnXr, type GpuDevice, type GpuTexture } from "./dawn.js";

const webgpuLog = logger("webgpu");

const ENUMERATE_IMAGES =
  "int32_t xrEnumerateSwapchainImagesVulkan2(void *swapchain, uint32_t imageCapacityInput, _Out_ uint32_t *imageCountOutput, _Inout_ XrSwapchainImageVulkan2KHR *images)";

/** VkFormat -> WebGPU format, in order of preference: unorm first, as the GLES path. */
const FORMATS: ReadonlyArray<readonly [number, string]> = [
  [37, "rgba8unorm"], // VK_FORMAT_R8G8B8A8_UNORM
  [44, "bgra8unorm"], // VK_FORMAT_B8G8R8A8_UNORM
  [43, "rgba8unorm-srgb"], // VK_FORMAT_R8G8B8A8_SRGB
  [50, "bgra8unorm-srgb"], // VK_FORMAT_B8G8R8A8_SRGB
];

function chooseFormat(xr: XrHandle, session: unknown): readonly [number, string] {
  const offered = enumerateSwapchainFormats(xr, session);
  const chosen = FORMATS.find(([vkFormat]) => offered.includes(vkFormat));
  if (chosen === undefined) throw new Error(`no usable swapchain format among VkFormats [${offered.join(", ")}]`);
  webgpuLog.info(`swapchain formats: [${offered.join(", ")}] -> ${chosen[1]} (VkFormat ${chosen[0]})`);
  return chosen;
}

/** One swapchain shared by the eyes, so the session's swapchain index is always 0. */
export class VkStereoSwapchain implements SessionSwapchains<GpuTexture> {
  /** ProjectionLayer's view of a swapchain set: one, shared by the eyes. */
  readonly handles: unknown[] = [];
  /** The swapchain's VkImages, as xrEnumerateSwapchainImages gave them. */
  readonly images: bigint[];
  readonly format: string;
  /** The usage of every wrapped texture. */
  readonly textureUsage: number;
  /** The VkImage acquired for the current frame (null between frames). */
  currentImage: bigint | null = null;
  private current: GpuTexture | null = null;

  /** `width`/`height`: the per-eye view size. */
  constructor(
    private readonly xr: XrHandle,
    bootstrap: LoaderBootstrap,
    session: unknown,
    private readonly dawnXr: DawnXr,
    private readonly device: GpuDevice,
    readonly eyeCount: number,
    readonly width: number,
    readonly height: number,
    readable = false,
  ) {
    const [vkFormat, format] = chooseFormat(xr, session);
    this.format = format;
    this.textureUsage = GPU_TEXTURE_USAGE_RENDER_ATTACHMENT | (readable ? GPU_TEXTURE_USAGE_COPY_SRC : 0);
    const swapchain = createSwapchain(xr, session, {
      format: vkFormat,
      width,
      height,
      arraySize: eyeCount,
      usageFlags: gen.XR_SWAPCHAIN_USAGE_COLOR_ATTACHMENT_BIT | (readable ? gen.XR_SWAPCHAIN_USAGE_TRANSFER_SRC_BIT : 0),
    });
    this.handles.push(swapchain);

    const enumerateImages = resolveXrFunction(bootstrap, xr.raw, "xrEnumerateSwapchainImages", ENUMERATE_IMAGES);
    this.images = enumerateSwapchainImages(enumerateImages, swapchain, gen.XR_TYPE_SWAPCHAIN_IMAGE_VULKAN2_KHR).map((image) =>
      BigInt(image as number | bigint),
    );
    webgpuLog.info(
      `stereo swapchain ${width}x${height} x ${eyeCount} layers with ${this.images.length} images ` +
        `(VkImages ${this.images.map((image) => "0x" + image.toString(16)).join(",")})`,
    );
  }

  /** Each image holds every eye, as an array layer. */
  get imageWidth(): number {
    return this.width;
  }

  subImage(eye: number): EyeSubImage {
    return { swapchain: 0, arrayIndex: eye, x: 0, y: 0, width: this.width, height: this.height };
  }

  /** Acquires + waits the next image and wraps it: the returned texture is that image, for this frame only. */
  acquire(): GpuTexture {
    const image = this.images[acquireSwapchainImage(this.xr, this.handles[0])];
    this.currentImage = image;
    this.current = this.dawnXr.wrapSwapchainImage(this.device, image, {
      width: this.width,
      height: this.height,
      layers: this.eyeCount,
      format: this.format,
      usage: this.textureUsage,
    });
    return this.current;
  }

  /** Call after the frame's queue.submit: hands the image back to the runtime. */
  release(): void {
    const texture = this.current!;
    this.current = null;
    this.currentImage = null;
    if (!this.dawnXr.finishSwapchainImage(this.device, texture)) throw new Error("finishSwapchainImage: submit failed");
    texture.destroy();
    releaseSwapchainImage(this.xr, this.handles[0]);
  }

  destroy(): void {
    destroySwapchains(this.xr, this.handles);
  }
}
