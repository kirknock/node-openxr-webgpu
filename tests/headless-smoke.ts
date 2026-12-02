/**
 * Headless WebGPU (src/headless.ts) with Babylon.js, no OpenXR session:
 *
 *   - startHeadlessWebGPU() + WebGPUEngine: a cleared frame reads back red
 *   - a second engine after the first is disposed (an adapter per request:
 *     a Dawn adapter makes one device, and dispose destroys it)
 *   - a GLSL ShaderMaterial (glslang + twgsl from the bridges), with a twgsl
 *     jsPath given to initAsync that must be ignored, renders green
 *   - the compilers leave no uncaughtException/unhandledRejection handlers
 */
import { startHeadlessWebGPU } from "../src/headless.js";

const SIZE = 64;

function fail(msg: string): never {
  console.error(`HEADLESS WEBGPU SMOKE: FAIL (${msg})`);
  process.exit(1);
}

type Any = Record<string, any>;

async function main(): Promise<void> {
  const handlersBefore = process.listenerCount("uncaughtException") + process.listenerCount("unhandledRejection");
  let current: Any | null = null;
  const page = await startHeadlessWebGPU(SIZE, SIZE, () => current?._device);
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
