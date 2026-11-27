/**
 * XRGPUBinding of the WebXR/WebGPU binding, projection layers only. There is
 * deliberately no getSubImage: without it Babylon reports quad and other
 * composition layers as unavailable instead of failing on them.
 */
import type { FrameTarget } from "./frame-target.js";
import { XRGPUSubImage } from "./xr-gpu-sub-image.js";
import { XRProjectionLayer } from "./xr-projection-layer.js";

/** The session's target, set by install.ts: a page has one binding target per session. */
let frameTarget: FrameTarget | null = null;

export function setBindingTarget(target: FrameTarget): void {
  frameTarget = target;
}

export class XRGPUBinding {
  private readonly target: FrameTarget;

  constructor(_session: unknown, device: unknown) {
    if (frameTarget === null || frameTarget.device !== device) throw new TypeError("XRGPUBinding: not the XR-compatible device");
    this.target = frameTarget;
  }

  get nativeProjectionScaleFactor(): number {
    return 1;
  }

  getPreferredColorFormat(): string {
    return this.target.format;
  }

  createProjectionLayer(init: { depthStencilFormat?: string } = {}): XRProjectionLayer {
    return new XRProjectionLayer(this.target, init);
  }

  getViewSubImage(layer: XRProjectionLayer, view: { eye: string }): XRGPUSubImage {
    const color = this.target.colorTexture;
    if (color === null) throw new DOMException("no XR frame is being rendered", "InvalidStateError");
    return new XRGPUSubImage(color, layer.depthStencilTexture, view.eye === "right" ? 1 : 0, layer.textureWidth, layer.textureHeight);
  }
}
