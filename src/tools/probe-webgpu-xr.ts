/**
 * Feasibility probe for the WebGPU path, run by
 * hand on the target: WebGPU renders straight into OpenXR swapchain images
 * on the Vulkan device OpenXR created. No Babylon, no IWER, no app.
 *
 * What you should see for the requested frames: the left eye a slowly pulsing
 * warm colour, the right eye a cool one, and 2 m ahead near eye level a triangle
 * fixed in the world, pointing up: white tip, red bottom-left, green
 * bottom-right.
 *
 * Usage: npm run probe:webgpu-xr [-- --frames 600] [--validate] [--verify-pixels]
 *   --validate: Dawn with the Vulkan validation layers (if installed).
 *   --verify-pixels: also checks those pixels by reading one swapchain image
 *     back, which needs a transfer usage on the swapchain; the triangle must be
 *     in view, as with the dev VM's fixed head.
 * On a package: XR_RUNTIME_JSON=<manifest> node dist/tools/probe-webgpu-xr.js
 */
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { FrameTiming } from "@kirknock/node-openxr-core/timing.js";
import { argInt } from "@kirknock/node-openxr-core/args.js";
import { OpenXrSession, type DirectFrameRenderer, type EyeViewPose } from "@kirknock/node-openxr-core/xr/session.js";
import type { EyeSubImage } from "@kirknock/node-openxr-core/xr/session-graphics.js";
import { logger } from "@kirknock/node-openxr-core/log.js";
import { WebGpuSessionGraphics } from "../native/session-graphics.js";
import {
  GPU_BUFFER_USAGE_COPY_DST,
  GPU_BUFFER_USAGE_MAP_READ,
  GPU_BUFFER_USAGE_UNIFORM,
  GPU_MAP_MODE_READ,
  GPU_SHADER_STAGE_FRAGMENT,
  GPU_SHADER_STAGE_VERTEX,
  type GpuBuffer,
  type GpuDevice,
  type GpuTexture,
} from "../native/dawn.js";

const probeLog = logger("probe");

/** One draw's uniforms; minUniformBufferOffsetAlignment is at most 256. */
const DRAW_STRIDE = 256;
const DRAWS_PER_EYE = 2;
const NEAR = 0.05;
const FAR = 100;
/** Where the triangle stands, in the floor-level reference space. */
const TRIANGLE_POSITION = [0, 1.5, -2] as const;

const SHADER = /* wgsl */ `
struct Draw { mvp: mat4x4f, tint: vec4f };
@group(0) @binding(0) var<uniform> draw: Draw;

struct Varying { @builtin(position) position: vec4f, @location(0) color: vec4f };

@vertex fn vs(@builtin(vertex_index) index: u32) -> Varying {
  // 0-2: a triangle covering the viewport. 3-5: the world triangle, tip up.
  var positions = array<vec3f, 6>(
    vec3f(-1, -1, 0.5), vec3f(3, -1, 0.5), vec3f(-1, 3, 0.5),
    vec3f(-0.4, -0.3, 0), vec3f(0.4, -0.3, 0), vec3f(0, 0.5, 0),
  );
  var corners = array<vec4f, 6>(
    draw.tint, draw.tint, draw.tint,
    vec4f(1, 0, 0, 1), vec4f(0, 1, 0, 1), vec4f(1, 1, 1, 1),
  );
  var out: Varying;
  out.position = draw.mvp * vec4f(positions[index], 1);
  out.color = corners[index];
  return out;
}

@fragment fn fs(input: Varying) -> @location(0) vec4f { return input.color; }
`;

type Mat4 = Float32Array;

/** Off-axis projection with WebGPU's [0,1] depth range. Column-major. */
function projection(fov: EyeViewPose["fov"]): Mat4 {
  const left = Math.tan(fov.angleLeft);
  const right = Math.tan(fov.angleRight);
  const up = Math.tan(fov.angleUp);
  const down = Math.tan(fov.angleDown);
  const m = new Float32Array(16);
  m[0] = 2 / (right - left);
  m[5] = 2 / (up - down);
  m[8] = (right + left) / (right - left);
  m[9] = (up + down) / (up - down);
  m[10] = FAR / (NEAR - FAR);
  m[11] = -1;
  m[14] = (NEAR * FAR) / (NEAR - FAR);
  return m;
}

/** World-to-eye: the inverse of the eye's rigid pose. Column-major. */
function viewMatrix(pose: EyeViewPose): Mat4 {
  const { x, y, z, w } = pose.orientation;
  const p = pose.position;
  // Rows of the eye's rotation = columns of its inverse.
  const r = [
    1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y),
    2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x),
    2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y),
  ];
  const m = new Float32Array(16);
  m[0] = r[0]; m[1] = r[3]; m[2] = r[6];
  m[4] = r[1]; m[5] = r[4]; m[6] = r[7];
  m[8] = r[2]; m[9] = r[5]; m[10] = r[8];
  m[12] = -(m[0] * p.x + m[4] * p.y + m[8] * p.z);
  m[13] = -(m[1] * p.x + m[5] * p.y + m[9] * p.z);
  m[14] = -(m[2] * p.x + m[6] * p.y + m[10] * p.z);
  m[15] = 1;
  return m;
}

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[column * 4 + k];
      out[column * 4 + row] = sum;
    }
  }
  return out;
}

function translation(position: readonly [number, number, number]): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  m.set(position, 12);
  return m;
}

const IDENTITY = translation([0, 0, 0]);

function createPipeline(device: GpuDevice, format: string, eyeCount: number) {
  const uniforms = device.createBuffer({
    size: DRAW_STRIDE * DRAWS_PER_EYE * eyeCount,
    usage: GPU_BUFFER_USAGE_UNIFORM | GPU_BUFFER_USAGE_COPY_DST,
  });
  const bindGroupLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPU_SHADER_STAGE_VERTEX | GPU_SHADER_STAGE_FRAGMENT,
        buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 80 },
      },
    ],
  });
  const module = device.createShaderModule({ code: SHADER });
  const pipeline = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] }),
    vertex: { module, entryPoint: "vs" },
    fragment: { module, entryPoint: "fs", targets: [{ format }] },
    primitive: { topology: "triangle-list", cullMode: "none" },
  });
  const bindGroup = device.createBindGroup({
    layout: bindGroupLayout,
    entries: [{ binding: 0, resource: { buffer: uniforms, size: 80 } }],
  });
  return { uniforms, pipeline, bindGroup };
}

/** Image pixel of a triangle-local point, seen through `viewProjection`: WebGPU's y is up, the image's down. */
function projectToPixel(viewProjection: Mat4, local: readonly [number, number], sub: EyeSubImage): [number, number] {
  const m = viewProjection;
  const x = TRIANGLE_POSITION[0] + local[0];
  const y = TRIANGLE_POSITION[1] + local[1];
  const z = TRIANGLE_POSITION[2];
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  const ndcX = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
  const ndcY = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
  return [Math.round(sub.x + ((ndcX + 1) / 2) * sub.width), Math.round(sub.y + ((1 - ndcY) / 2) * sub.height)];
}

/** Weighted triangle point: `corner` (0 left, 1 right, 2 tip) at 85%, the other two sharing the rest. */
function nearCorner(corner: number): [number, number] {
  const corners: ReadonlyArray<readonly [number, number]> = [[-0.4, -0.3], [0.4, -0.3], [0, 0.5]];
  const weight = (i: number): number => (i === corner ? 0.85 : 0.075);
  return [0, 1].map((axis) => corners.reduce((sum, point, i) => sum + point[axis] * weight(i), 0)) as [number, number];
}

/** Checks each eye's background and the triangle's three corners in a read-back image. Returns problems. */
function checkPixels(
  pixels: Uint8Array,
  bytesPerRow: number,
  subImages: EyeSubImage[],
  viewProjections: Mat4[],
  format: string,
  height: number,
): string[] {
  const swapRb = format.startsWith("bgra");
  /** The buffer holds one image per eye's array layer, one after the other. */
  const read = (eye: number, x: number, y: number): number[] => {
    const i = (eye * height + y) * bytesPerRow + x * 4;
    return swapRb ? [pixels[i + 2], pixels[i + 1], pixels[i], pixels[i + 3]] : [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
  };
  const problems: string[] = [];
  subImages.forEach((sub, eye) => {
    const background = read(eye, sub.x + 4, sub.y + 4);
    const [r, , b, a] = background;
    probeLog.info(`eye ${eye} background: ${background.join(",")}`);
    if (a !== 255 || (eye === 0 ? r <= b : b <= r)) problems.push(`eye ${eye} has the wrong background (${r},${b},${a})`);
    const expected: Array<[string, (p: number[]) => boolean]> = [
      ["red bottom-left", (p) => p[0] > 170 && p[1] < 90],
      ["green bottom-right", (p) => p[1] > 170 && p[0] < 90],
      ["white tip", (p) => p[0] > 170 && p[1] > 170 && p[2] > 170],
    ];
    expected.forEach(([name, matches], corner) => {
      const [x, y] = projectToPixel(viewProjections[eye], nearCorner(corner), sub);
      if (x < sub.x || x >= sub.x + sub.width || y < 0 || y >= height) {
        problems.push(`eye ${eye}: the ${name} corner is out of view`);
        return;
      }
      const pixel = read(eye, x, y);
      probeLog.info(`eye ${eye} ${name} at ${x},${y}: ${pixel.join(",")}`);
      if (!matches(pixel)) problems.push(`eye ${eye}: expected ${name} at ${x},${y}, found ${pixel.join(",")}`);
    });
  });
  return problems;
}

async function main(): Promise<void> {
  const frames = argInt("frames", 600);
  const verifyPixels = process.argv.includes("--verify-pixels");
  // The app's own session and WebGPU graphics; only the drawing below is the probe's.
  const graphics = new WebGpuSessionGraphics({ validate: process.argv.includes("--validate"), readable: verifyPixels });
  const env = xrEnv(process.env, xrEnvDebug(process.env));
  const session = new OpenXrSession<GpuTexture>({ ...resolveProfile(env), passthrough: false }, new FrameTiming(false), graphics, env);
  await session.init("node-openxr-webgpu-probe", { seeThrough: false });
  const { device } = graphics;
  const swapchain = graphics.swapchains!;
  probeLog.info("G1 device adoption: OK (Dawn's device came from xrCreateVulkanDeviceKHR and the session accepted it)");

  const errors: string[] = [];
  device.addEventListener("uncapturederror", (event) => {
    if (errors.length < 5) probeLog.error(`WebGPU error: ${event.error.message}`);
    errors.push(event.error.message);
  });
  device.lost.then(
    (info) => {
      if (info.reason !== "destroyed") errors.push(`device lost: ${info.message}`);
    },
    () => {},
  );

  const eyeCount = swapchain.eyeCount;
  const subImages = Array.from({ length: eyeCount }, (_, eye) => swapchain.subImage(eye));
  const { uniforms, pipeline, bindGroup } = createPipeline(device, swapchain.format, eyeCount);
  const uniformData = new Float32Array((DRAW_STRIDE * DRAWS_PER_EYE * eyeCount) / 4);
  const triangleModel = translation(TRIANGLE_POSITION);
  const seenImages = new Set<bigint>();
  const bytesPerRow = Math.ceil((swapchain.width * 4) / 256) * 256;
  /** Which rendered frame is read back: late enough for the runtime to have settled. */
  const verifyAt = verifyPixels ? Math.min(10, Math.max(0, frames - 5)) : -1;
  let pixelProblems: string[] = verifyPixels ? ["no frame was read back"] : [];
  let identityOk = true;
  let rendered = 0;

  const render: DirectFrameRenderer<GpuTexture> = async (frame, views, [texture]) => {
    if (swapchain.currentImage === null || graphics.dawnXr.swapchainImageHandle(texture) !== swapchain.currentImage) identityOk = false;
    if (texture.usage !== swapchain.textureUsage) identityOk = false;
    if (swapchain.currentImage !== null) seenImages.add(swapchain.currentImage);

    const pulse = 0.5 + 0.5 * Math.sin(frame / 30);
    const viewProjections = views.map((view) => multiply(projection(view.fov), viewMatrix(view)));
    viewProjections.forEach((viewProjection, eye) => {
      const background = (eye * DRAWS_PER_EYE * DRAW_STRIDE) / 4;
      uniformData.set(IDENTITY, background);
      uniformData.set(eye === 0 ? [0.25 + 0.5 * pulse, 0.12, 0.05, 1] : [0.05, 0.12, 0.25 + 0.5 * pulse, 1], background + 16);
      uniformData.set(multiply(viewProjection, triangleModel), background + DRAW_STRIDE / 4);
    });
    device.queue.writeBuffer(uniforms, 0, uniformData);

    const encoder = device.createCommandEncoder();
    // One clearing pass per eye, as WebGPU content renders: each clears only its own layer.
    subImages.forEach((sub, eye) => {
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: texture.createView({ dimension: "2d", baseArrayLayer: sub.arrayIndex, arrayLayerCount: 1 }),
            loadOp: "clear",
            storeOp: "store",
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setViewport(sub.x, sub.y, sub.width, sub.height, 0, 1);
      pass.setScissorRect(sub.x, sub.y, sub.width, sub.height);
      pass.setBindGroup(0, bindGroup, [eye * DRAWS_PER_EYE * DRAW_STRIDE]);
      pass.draw(3, 1, 0);
      pass.setBindGroup(0, bindGroup, [(eye * DRAWS_PER_EYE + 1) * DRAW_STRIDE]);
      pass.draw(3, 1, 3);
      pass.end();
    });
    let readback: GpuBuffer | null = null;
    if (rendered++ === verifyAt) {
      const layerBytes = bytesPerRow * swapchain.height;
      readback = device.createBuffer({ size: layerBytes * eyeCount, usage: GPU_BUFFER_USAGE_MAP_READ | GPU_BUFFER_USAGE_COPY_DST });
      for (let eye = 0; eye < eyeCount; eye++) {
        encoder.copyTextureToBuffer(
          { texture, origin: { z: eye } },
          { buffer: readback, offset: eye * layerBytes, bytesPerRow },
          { width: swapchain.width, height: swapchain.height },
        );
      }
    }
    device.queue.submit([encoder.finish()]);
    // The session releases the image once this returns; the copy is already submitted.
    if (readback !== null) {
      await readback.mapAsync(GPU_MAP_MODE_READ);
      pixelProblems = checkPixels(new Uint8Array(readback.getMappedRange()), bytesPerRow, subImages, viewProjections, swapchain.format, swapchain.height);
      readback.unmap();
      readback.destroy();
    }
  };

  await session.begin();
  const started = Date.now();
  const stats = await session.runFrames(null, frames, undefined, undefined, render);
  const seconds = (Date.now() - started) / 1000;
  const cleanExit = await session.end();

  // Reported before teardown, so a crash there cannot lose them.
  probeLog.info(
    `${stats.framesSubmitted} frames submitted, ${stats.framesSkipped} skipped in ${seconds.toFixed(1)}s ` +
      `(${(stats.framesSubmitted / Math.max(seconds, 0.001)).toFixed(1)} fps); ` +
      `${seenImages.size}/${swapchain.images.length} swapchain images used`,
  );
  probeLog.info(`G3 zero copy: ${identityOk ? "OK" : "FAILED"} (every wrapped texture was the acquired VkImage, usage as requested)`);
  probeLog.info(`G4 session stop: ${cleanExit ? "OK" : "FAILED"} (requestExit -> STOPPING -> xrEndSession)`);
  probeLog.info(`WebGPU errors: ${errors.length}`);
  if (verifyPixels) {
    probeLog.info(`pixel check: ${pixelProblems.length === 0 ? "OK" : "FAILED"} (one swapchain image read back)`);
  }
  probeLog.info("G2 pixels: look in the headset, see the top of this file");

  await session.shutdown();
  probeLog.info("G4 teardown: OK (swapchain, session, device and instance destroyed)");

  const problems = [
    ...(identityOk ? [] : ["wrapped image mismatch"]),
    ...(cleanExit ? [] : ["session did not stop"]),
    ...(errors.length > 0 ? [`${errors.length} WebGPU errors`] : []),
    ...(stats.framesSubmitted === 0 ? ["no frame submitted"] : []),
    ...pixelProblems,
  ];
  console.log(problems.length === 0 ? "WEBGPU XR PROBE: PASS (check G2 by eye)" : `WEBGPU XR PROBE: FAIL (${problems.join("; ")})`);
  process.exit(problems.length === 0 ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error("WEBGPU XR PROBE: FAIL", err);
  process.exit(1);
});
