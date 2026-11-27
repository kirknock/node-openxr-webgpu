/**
 * Adds the WebXR Layers + WebGPU binding surface to the running IWER, without
 * editing it or @kirknock/node-openxr-core's webxr/. Only a WebGPU run installs this:
 *
 *   - session features `webgpu` and `layers`
 *   - globals XRGPUBinding, XRGPUSubImage, XRProjectionLayer
 *   - updateRenderState({ layers }): IWER delivers frames only with a baseLayer,
 *     so the first such call also sets a hidden inert XRWebGLLayer
 *   - getViewerPose: projections in WebGPU's [0,1] depth range
 */
import { XRFrame, XRSession } from "iwer";
import { createFakeGlContext } from "@kirknock/node-openxr-core/platform/env-shims.js";
import type { FrameTarget } from "./frame-target.js";
import { setBindingTarget, XRGPUBinding } from "./xr-gpu-binding.js";
import { XRGPUSubImage } from "./xr-gpu-sub-image.js";
import { XRProjectionLayer } from "./xr-projection-layer.js";

const FEATURES = ["webgpu", "layers"];

type RenderStateInit = { layers?: unknown[]; baseLayer?: unknown } & Record<string, unknown>;

interface SessionProto {
  updateRenderState(state?: RenderStateInit): void;
  renderState: { baseLayer: unknown; layers?: unknown[] };
}

const sessionLayers = new WeakMap<object, unknown[]>();
/** Each projection's last rewritten depth term: it marks a matrix already in [0,1]. */
const remapped = new WeakMap<Float32Array, number>();

/** z' = (z + w) / 2, so clip depth [-w,w] becomes [0,w]. Idempotent per written matrix. */
export function remapProjectionDepth(m: Float32Array): void {
  if (remapped.get(m) === m[10]) return;
  for (let column = 0; column < 4; column++) {
    m[column * 4 + 2] = 0.5 * m[column * 4 + 2] + 0.5 * m[column * 4 + 3];
  }
  remapped.set(m, m[10]);
}

function patchSession(target: () => FrameTarget): void {
  const proto = XRSession.prototype as unknown as SessionProto & { __layersPatched?: boolean };
  if (proto.__layersPatched === true) return;
  const updateRenderState = proto.updateRenderState;
  proto.updateRenderState = function (this: SessionProto, state: RenderStateInit = {}) {
    const { layers, ...rest } = state;
    if (layers !== undefined) {
      sessionLayers.set(this, layers);
      if (this.renderState.baseLayer === null && rest.baseLayer === undefined) {
        const XRWebGLLayer = (globalThis as unknown as { XRWebGLLayer: new (session: unknown, context: unknown) => unknown }).XRWebGLLayer;
        const { width, height, eyeCount } = target();
        rest.baseLayer = new XRWebGLLayer(this, createFakeGlContext(width * eyeCount, height));
      }
    }
    updateRenderState.call(this, rest);
  };
  const renderState = Object.getOwnPropertyDescriptor(XRSession.prototype, "renderState")!;
  Object.defineProperty(XRSession.prototype, "renderState", {
    configurable: true,
    get(this: object) {
      const state = (renderState.get as () => { layers?: unknown[] }).call(this);
      state.layers = sessionLayers.get(this) ?? [];
      return state;
    },
  });
  proto.__layersPatched = true;
}

function patchViewerPose(): void {
  const proto = XRFrame.prototype as unknown as {
    getViewerPose(space: unknown): { views: ReadonlyArray<{ projectionMatrix: Float32Array }> } | null;
    __depthPatched?: boolean;
  };
  if (proto.__depthPatched === true) return;
  const getViewerPose = proto.getViewerPose;
  proto.getViewerPose = function (this: unknown, space: unknown) {
    const pose = getViewerPose.call(this, space);
    for (const view of pose?.views ?? []) remapProjectionDepth(view.projectionMatrix);
    return pose;
  };
  proto.__depthPatched = true;
}

/** Call after installIwerRuntime(), which applies its own getViewerPose patch first. */
export function installWebGpuLayers(device: { supportedFeatures: string[] }, target: FrameTarget): void {
  for (const feature of FEATURES) {
    if (!device.supportedFeatures.includes(feature)) device.supportedFeatures.push(feature);
  }
  setBindingTarget(target);
  patchSession(() => target);
  patchViewerPose();
  Object.assign(globalThis, { XRGPUBinding, XRGPUSubImage, XRProjectionLayer });
}
