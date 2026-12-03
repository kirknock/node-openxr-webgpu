/**
 * The WebXR Layers + WebGPU binding surface (src/xr/) on IWER with a mock
 * GPUDevice; needs no GPU, so it runs anywhere:
 *
 *   1. features `webgpu` and `layers` are offered; the globals have the shape
 *      Babylon checks, and no getSubImage (composition layers stay unavailable)
 *   2. only the XR-compatible device gets a binding; a layer has its colour's
 *      size and array length, and a depth array of its own
 *   3. layers alone get frames delivered, with renderState.layers set
 *   4. each eye's sub-image is this frame's texture at that eye's array layer;
 *      asking outside a frame throws
 *   5. projections land in WebGPU's [0,1] depth range, however often they are read
 *   6. the renderer option: webgl2 by default, and a typo is an error
 */
import { parseRenderer, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { installIwerRuntime, setEyeViewSource, type EyeView } from "@kirknock/node-openxr-core/webxr/iwer-runtime.js";
import { installWebGpuLayers, remapProjectionDepth } from "../src/xr/install.js";
import type { FrameTarget } from "../src/xr/frame-target.js";
import type { GpuDevice, GpuTexture } from "../src/native/dawn.js";

function fail(msg: string): never {
  console.error(`XR-LAYER SMOKE: FAIL (${msg})`);
  process.exit(1);
}

const NEAR = 0.1;
const FAR = 100;
const WIDTH = 800;
const HEIGHT = 600;

async function main(): Promise<void> {
  if (parseRenderer(undefined) !== "webgl2" || parseRenderer("webgpu") !== "webgpu") fail("renderer names");
  let typo = false;
  try {
    parseRenderer("webgpu2");
  } catch {
    typo = true;
  }
  if (!typo) fail("an unknown renderer must be an error");

  const { device, pump } = installIwerRuntime(xrEnvDebug(process.env));
  device.stereoEnabled = true;
  const eye = (x: number): EyeView => ({
    position: { x, y: 1.6, z: 0 },
    orientation: { x: 0, y: 0, z: 0, w: 1 },
    fov: { angleLeft: -0.8, angleRight: 0.8, angleUp: 0.8, angleDown: -0.8 },
  });
  setEyeViewSource(() => [eye(-0.03), eye(0.03)]);

  const created: Array<{ size: number[]; format: string; usage: number }> = [];
  const gpuDevice = {
    createTexture(descriptor: { size: number[]; format: string; usage: number }) {
      created.push(descriptor);
      return { depth: true };
    },
  } as unknown as GpuDevice;
  const colour = { colour: true } as unknown as GpuTexture;
  const target: FrameTarget = { device: gpuDevice, format: "rgba8unorm", width: WIDTH, height: HEIGHT, eyeCount: 2, colorTexture: null };
  installWebGpuLayers(device, target);

  const G = globalThis as unknown as Record<string, { prototype: Record<string, unknown> } & (new (...args: unknown[]) => never)>;
  for (const method of ["createProjectionLayer", "getViewSubImage", "getPreferredColorFormat"]) {
    if (typeof G.XRGPUBinding.prototype[method] !== "function") fail(`XRGPUBinding.${method} is missing`);
  }
  if (G.XRGPUBinding.prototype.getSubImage !== undefined) fail("getSubImage must stay absent");
  if (typeof G.XRGPUSubImage.prototype.getViewDescriptor !== "function") fail("XRGPUSubImage.getViewDescriptor is missing");
  console.log("[smoke] features and globals: OK");

  const xr = (globalThis as unknown as { navigator: { xr: XRSystem } }).navigator.xr;
  const session = await xr.requestSession("immersive-vr", { requiredFeatures: ["webgpu", "layers"], optionalFeatures: ["local-floor"] });
  void session.updateRenderState({ depthNear: NEAR, depthFar: FAR });
  const floor = await session.requestReferenceSpace("local-floor");

  let refused = false;
  try {
    new G.XRGPUBinding(session, {});
  } catch {
    refused = true;
  }
  if (!refused) fail("a binding on another device must be refused");
  type Binding = {
    getPreferredColorFormat(): string;
    createProjectionLayer(init: { depthStencilFormat?: string }): { textureWidth: number; textureHeight: number; textureArrayLength: number };
    getViewSubImage(layer: unknown, view: unknown): {
      colorTexture: unknown;
      depthStencilTexture: unknown;
      viewport: { x: number; y: number; width: number; height: number };
      getViewDescriptor(): { baseArrayLayer: number };
    };
  };
  const binding = new G.XRGPUBinding(session, gpuDevice) as unknown as Binding;
  if (binding.getPreferredColorFormat() !== "rgba8unorm") fail("preferred format is not the swapchain's");
  const layer = binding.createProjectionLayer({ depthStencilFormat: "depth24plus-stencil8" });
  if (layer.textureWidth !== WIDTH || layer.textureHeight !== HEIGHT || layer.textureArrayLength !== 2) fail("the layer has the wrong shape");
  if (created.length !== 1 || created[0].size.join() !== `${WIDTH},${HEIGHT},2` || created[0].format !== "depth24plus-stencil8") {
    fail(`depth texture: ${JSON.stringify(created)}`);
  }
  console.log("[smoke] binding and projection layer: OK");

  void session.updateRenderState({ layers: [layer] } as unknown as XRRenderStateInit);

  let checked = false;
  const onFrame = (_time: number, frame: XRFrame): void => {
    const layers = (session.renderState as unknown as { layers: unknown[] }).layers;
    if (layers.length !== 1 || layers[0] !== layer) fail("renderState.layers is not what was set");
    const pose = frame.getViewerPose(floor);
    if (pose === undefined || pose.views.length !== 2) fail("no stereo viewer pose");
    const [left, right] = pose.views;

    let outside = false;
    try {
      binding.getViewSubImage(layer, left);
    } catch {
      outside = true;
    }
    if (!outside) fail("a sub-image outside a rendered frame must be refused");
    target.colorTexture = colour;
    const leftImage = binding.getViewSubImage(layer, left);
    const rightImage = binding.getViewSubImage(layer, right);
    target.colorTexture = null;
    if (leftImage.colorTexture !== colour || rightImage.colorTexture !== colour) fail("a sub-image is not this frame's texture");
    if (leftImage.getViewDescriptor().baseArrayLayer !== 0 || rightImage.getViewDescriptor().baseArrayLayer !== 1) fail("wrong array layer per eye");
    if (leftImage.depthStencilTexture === null) fail("the depth texture is missing");
    if (leftImage.viewport.width !== WIDTH || leftImage.viewport.height !== HEIGHT || leftImage.viewport.x !== 0) fail("wrong viewport");
    console.log("[smoke] frames on layers alone, per-eye sub-images: OK");

    // Clip depth of a point `d` metres ahead, on the eye's axis.
    const depthAt = (m: Float32Array, d: number): number => (m[10] * -d + m[14]) / (m[11] * -d + m[15]);
    const m = left.projectionMatrix;
    const near = depthAt(m, NEAR);
    const far = depthAt(m, FAR);
    if (Math.abs(near) > 1e-4 || Math.abs(far - 1) > 1e-4) fail(`depth range ${near}..${far}, expected 0..1`);
    const again = frame.getViewerPose(floor)!.views[0].projectionMatrix;
    if (Math.abs(depthAt(again, NEAR)) > 1e-4 || Math.abs(depthAt(again, FAR) - 1) > 1e-4) fail("a second read changed the depth range");
    const copy = Float32Array.from(again);
    remapProjectionDepth(again);
    if (again.some((value, i) => value !== copy[i])) fail("remapping twice is not idempotent");
    console.log("[smoke] projections in [0,1] depth: OK");
    checked = true;
  };
  session.requestAnimationFrame(onFrame);
  for (let i = 0; i < 5 && !checked; i++) {
    pump.pump();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  if (!checked) fail("no frame was delivered");
  console.log("XR-LAYER SMOKE: PASS");
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error(err);
  fail("exception");
});
