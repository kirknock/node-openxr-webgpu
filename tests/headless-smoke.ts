/**
 * Headless WebGPU (src/headless.ts) with Babylon.js, no OpenXR session:
 *
 *   - startHeadlessWebGPU() + WebGPUEngine: a cleared frame reads back red
 *   - at setHardwareScalingLevel(0.5) the canvas texture is twice the page
 *     size, frames are valid, and readPixels is the page size
 *   - createBindGroup with an entry missing its resource throws a TypeError,
 *     as in a browser (dawn.node aborted the process)
 *   - a second engine after the first is disposed (an adapter per request:
 *     a Dawn adapter makes one device, and dispose destroys it)
 *   - a GLSL ShaderMaterial (glslang + twgsl from the bridges), with a twgsl
 *     jsPath given to initAsync that must be ignored, renders green
 *   - the compilers leave no uncaughtException/unhandledRejection handlers
 */
import { startHeadlessWebGPU } from "../src/headless.js";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";

const SIZE = 64;

function fail(msg: string): never {
  console.error(`HEADLESS WEBGPU SMOKE: FAIL (${msg})`);
  process.exit(1);
}

type Any = Record<string, any>;

async function main(): Promise<void> {
  const handlersBefore = process.listenerCount("uncaughtException") + process.listenerCount("unhandledRejection");
  let current: Any | null = null;
  const page = await startHeadlessWebGPU(SIZE, SIZE, () => current?._device, xrEnv(process.env, xrEnvDebug(process.env)));
  const BABYLON = (await import("@babylonjs/core")) as Any;

  /** One frame: WebGPU submits its commands when the frame ends. */
  const frame = (engine: Any, scene: Any): void => {
    engine.beginFrame();
    scene.render();
    engine.endFrame();
  };
  const centre = async (): Promise<number[]> => {
    const px = await page.readPixels();
    const i = ((SIZE / 2) * SIZE + SIZE / 2) * 4;
    return [px[i], px[i + 1], px[i + 2]];
  };

  // 1. A cleared frame.
  let engine: Any = new BABYLON.WebGPUEngine(page.canvas, { antialias: false });
  current = engine;
  await engine.initAsync();
  let scene = new BABYLON.Scene(engine);
  scene.clearColor = new BABYLON.Color4(1, 0, 0, 1);
  new BABYLON.FreeCamera("c", new BABYLON.Vector3(0, 0, -2), scene);
  frame(engine, scene);
  const red = await centre();
  if (!(red[0] > 200 && red[1] < 50)) fail(`cleared frame reads ${red.join(",")}, not red`);
  scene.dispose();
  engine.dispose();
  console.log("[headless] cleared frame: ok");

  // 1b. A canvas twice the page size (setHardwareScalingLevel(0.5)).
  engine = new BABYLON.WebGPUEngine(page.canvas, { antialias: false });
  current = engine;
  await engine.initAsync();
  const errors: string[] = [];
  engine._device.addEventListener("uncapturederror", (e: Any) => errors.push(String(e.error?.message)));
  engine.setHardwareScalingLevel(0.5);
  scene = new BABYLON.Scene(engine);
  scene.clearColor = new BABYLON.Color4(0, 0, 1, 1);
  new BABYLON.FreeCamera("c", new BABYLON.Vector3(0, 0, -2), scene);
  frame(engine, scene);
  const texture = (page.canvas as unknown as Any).getContext("webgpu").getCurrentTexture();
  if (texture.width !== SIZE * 2 || texture.height !== SIZE * 2) fail(`canvas texture is ${texture.width}x${texture.height}, not ${SIZE * 2}x${SIZE * 2}`);
  const blue = await centre();
  const shown = await page.readPixels();
  if (shown.length !== SIZE * SIZE * 4) fail(`readPixels gave ${shown.length / 4} pixels, not ${SIZE * SIZE}`);
  if (!(blue[2] > 200 && blue[0] < 50)) fail(`scaled frame reads ${blue.join(",")}, not blue`);
  if (errors.length > 0) fail(`WebGPU errors at scaling 0.5: ${errors[0]}`);
  engine.setHardwareScalingLevel(1);
  // 1c. A bind group entry without its resource.
  const layout = engine._device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 2, texture: { sampleType: "float" } }] });
  let thrown: unknown = null;
  try {
    engine._device.createBindGroup({ layout, entries: [{ binding: 0, resource: undefined }] });
  } catch (e) {
    thrown = e;
  }
  if (!(thrown instanceof TypeError)) fail(`createBindGroup without a resource gave ${String(thrown)}, not a TypeError`);
  scene.dispose();
  engine.dispose();
  console.log("[headless] canvas at twice the page size, bind group without a resource: ok");

  // 2. A new engine after dispose, and 3. a GLSL shader with a jsPath that must be ignored.
  engine = new BABYLON.WebGPUEngine(page.canvas, { antialias: false });
  current = engine;
  await engine.initAsync(undefined, { jsPath: "http://127.0.0.1:9/twgsl.js", wasmPath: "http://127.0.0.1:9/twgsl.wasm" });
  scene = new BABYLON.Scene(engine);
  scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
  const camera = new BABYLON.FreeCamera("c", new BABYLON.Vector3(0, 0, -2), scene);
  camera.setTarget(BABYLON.Vector3.Zero());
  const plane = BABYLON.MeshBuilder.CreatePlane("p", { size: 4 }, scene);
  plane.material = new BABYLON.ShaderMaterial(
    "green",
    scene,
    {
      vertexSource: "precision highp float; attribute vec3 position; uniform mat4 worldViewProjection; void main(void) { gl_Position = worldViewProjection * vec4(position, 1.0); }",
      fragmentSource: "precision highp float; void main(void) { gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0); }",
    },
    { attributes: ["position"], uniforms: ["worldViewProjection"], shaderLanguage: BABYLON.ShaderLanguage.GLSL },
  );
  plane.material.backFaceCulling = false;
  await scene.whenReadyAsync();
  frame(engine, scene);
  const green = await centre();
  if (!(green[1] > 200 && green[0] < 50)) fail(`GLSL plane reads ${green.join(",")}, not green`);
  console.log("[headless] second engine, GLSL shader (glslang + twgsl): ok");

  const handlersAfter = process.listenerCount("uncaughtException") + process.listenerCount("unhandledRejection");
  if (handlersAfter > handlersBefore) fail(`the shader compilers left ${handlersAfter - handlersBefore} process handler(s)`);
  console.log("[headless] no process handlers left by the compilers: ok");

  scene.dispose();
  engine.dispose();
  console.log("HEADLESS WEBGPU SMOKE: PASS");
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error(err);
  fail("exception");
});
