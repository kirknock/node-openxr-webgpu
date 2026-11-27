/** What the WebXR layer classes render into: the session's swapchain, one array layer per eye. */
import type { GpuDevice, GpuTexture } from "../native/dawn.js";

export interface FrameTarget {
  device: GpuDevice;
  format: string;
  /** The per-eye view size. */
  width: number;
  height: number;
  eyeCount: number;
  /** This frame's acquired swapchain image; valid for this frame only. */
  colorTexture: GpuTexture | null;
}
