/**
 * What Babylon's WebGPU engine needs headless, on top of the shared bridges
 * (@kirknock/node-openxr-core's platform/babylon-headless.ts): the WGSL preloads (its
 * preloadStandardMaterialShaders), bitmap uploads in the destination's layout,
 * the shader compilers for GLSL-only content from the package's assets, and
 * post-process output in the eye's array layer. Global, so app code never
 * calls it.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DecodedImage } from "@kirknock/node-openxr-core/platform/image-polyfill.js";
import { preloadStandardMaterialShaders, SHADER_LANGUAGE } from "@kirknock/node-openxr-core/platform/babylon-headless.js";

function toHalfFloat(value: number): number {
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  f32[0] = value;
  const x = u32[0];
  const sign = (x >>> 31) & 0x1;
  let exponent = (x >>> 23) & 0xff;
  let mantissa = x & 0x7fffff;
  if (exponent === 0xff) return (sign << 15) | 0x7c00 | (mantissa !== 0 ? 0x200 : 0); // inf/nan
  exponent = exponent - 127 + 15;
  if (exponent >= 0x1f) return (sign << 15) | 0x7c00; // overflow -> inf
  if (exponent <= 0) {
    // subnormal half
    if (exponent < -10) return sign << 15;
    mantissa = (mantissa | 0x800000) >>> (1 - exponent);
    return (sign << 15) | (mantissa >>> 13);
  }
  return (sign << 15) | (exponent << 10) | (mantissa >>> 13);
}

/**
 * Browsers upload ImageBitmaps and canvases with copyExternalImageToTexture,
 * which converts formats (e.g. 8-bit source into an rgba16float texture);
 * dawn.node's accepts neither. So 2D canvases become their RGBA bytes, and a
 * DecodedImage takes the raw writeTexture path (it has byteLength), which needs
 * the exact destination layout, so its texels are converted first. Typed arrays
 * pass through untouched.
 */
async function installBitmapFormatBridge(): Promise<void> {
  const { WebGPUTextureManager } = await import("@babylonjs/core/Engines/WebGPU/webgpuTextureManager.js");
  const proto = WebGPUTextureManager.prototype as unknown as Record<string, unknown> & {
    updateTexture: (this: unknown, ...args: unknown[]) => unknown;
  };
  if (proto.__bitmapFormatBridge === true) return;
  proto.__bitmapFormatBridge = true;
  const original = proto.updateTexture;
  proto.updateTexture = function (this: unknown, ...args: unknown[]) {
    let source = args[0];
    const format = args[5];
    const canvas = source as { width: number; height: number; getContext?(type: string): { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } } };
    if (typeof canvas.getContext === "function") {
      const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      source = new DecodedImage(new Uint8Array(data.buffer, data.byteOffset, data.length), canvas.width, canvas.height);
      args[0] = source;
    }
    if (source instanceof DecodedImage && typeof format === "string") {
      const texels = source.width * source.height * 4;
      if (format.includes("rgba16float")) {
        const half = new Uint16Array(texels);
        for (let i = 0; i < texels; i++) half[i] = toHalfFloat(source[i] / 255);
        args[0] = half;
      } else if (format.includes("rgba32float")) {
        const full = new Float32Array(texels);
        for (let i = 0; i < texels; i++) full[i] = source[i] / 255;
        args[0] = full;
      }
    }
    return original.apply(this, args);
  };
}

/** An emscripten factory: a browser loads it with a script tag, from Babylon's CDN by default. */
type CompilerFactory = (wasmPath?: string) => Promise<unknown>;

/**
 * Serves file paths and `file:` URLs: one compiler's emscripten glue fetches its
 * wasm. Anything else goes to the real fetch.
 */
function installFileFetch(): void {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("file:") || url.startsWith("/")) {
      const path = url.startsWith("file:") ? fileURLToPath(url) : url;
      return new Response(readFileSync(path), { headers: { "content-type": "application/wasm" } });
    }
    return realFetch(input, init);
  });
}

/** Loads a compiler's emscripten script once, as a browser's script tag would: it sets a global factory. */
async function loadCompiler(assets: URL, name: "glslang" | "twgsl"): Promise<unknown> {
  const G = globalThis as unknown as Record<string, unknown>;
  const script = new URL(`${name}/${name}.js`, assets);
  // The script's Node path needs what ESM doesn't define.
  G.__dirname ??= fileURLToPath(new URL(".", script));
  G.__filename ??= fileURLToPath(script);
  G.require ??= createRequire(fileURLToPath(script));
  // Emscripten's Node path registers process handlers that rethrow: from then
  // on any uncaught error anywhere ended the process (exit 7), where a page
  // would log it. Whatever the compiler adds is taken off again.
  const events = ["uncaughtException", "unhandledRejection"] as const;
  type Listener = (...args: unknown[]) => void;
  const emitter = process as unknown as { listeners(event: string): Listener[]; removeListener(event: string, listener: Listener): unknown };
  const listeners = (event: string): Listener[] => emitter.listeners(event);
  const before = new Map(events.map((event) => [event, new Set(listeners(event))]));
  try {
    const module = (await import(pathToFileURL(fileURLToPath(script)).href)) as Record<string, unknown>;
    const factory = [module.default, module[name], G[name]].find((candidate) => typeof candidate === "function" && !lazyFactories.has(candidate));
    if (factory === undefined) throw new Error(`${script.href}: no ${name} factory`);
    return await (factory as CompilerFactory)(fileURLToPath(new URL(`${name}/${name}.wasm`, assets)));
  } finally {
    for (const event of events) {
      for (const listener of listeners(event)) {
        if (!before.get(event)!.has(listener)) emitter.removeListener(event, listener);
      }
    }
  }
}

const lazyFactories = new Set<unknown>();

/**
 * Most content has WGSL, so these load on first use. A NodeMaterial is GLSL by
 * default and so needs them, as does any GLSL-only ShaderMaterial.
 */
async function installShaderCompilers(): Promise<void> {
  const assets = new URL("assets/", import.meta.resolve("@babylonjs/core/package.json"));
  installFileFetch();
  const G = globalThis as unknown as { self: Record<string, unknown> };
  for (const name of ["glslang", "twgsl"] as const) {
    let instance: Promise<unknown> | null = null;
    const lazy: CompilerFactory = () => (instance ??= loadCompiler(assets, name));
    lazyFactories.add(lazy);
    G.self[name] = lazy;
  }
  // Without a jsPath Babylon goes straight to self.twgsl instead of a script
  // tag. A jsPath an app passes to initAsync (Babylon's test harness points it
  // at its dev server) is dropped too: loaded as a script, twgsl's Node path
  // read its .wasm with fs from a file: URL and aborted the process, and it
  // replaced self.twgsl. glslang needs nothing: Babylon tries self.glslang first.
  const { WebGPUTintWASM } = await import("@babylonjs/core/Engines/WebGPU/webgpuTintWASM.js");
  const tint = WebGPUTintWASM as unknown as { _TwgslDefaultOptions: unknown; prototype: { initTwgsl(options?: Record<string, unknown>): Promise<void> } };
  tint._TwgslDefaultOptions = { wasmPath: "twgsl.wasm" };
  const initTwgsl = tint.prototype.initTwgsl;
  tint.prototype.initTwgsl = function (options?: Record<string, unknown>): Promise<void> {
    return initTwgsl.call(this, options?.twgsl !== undefined ? options : { ...options, jsPath: undefined, wasmPath: "twgsl.wasm" });
  };
}

/**
 * Babylon's post-process manager binds an XR eye's output without its array
 * layer, as `_finalizeFrame` passes only the render target wrapper, so every eye
 * ends in layer 0: the left eye shows the right eye's view and the right stays
 * empty. This keeps the layer of the camera's target (WebXRLayerRenderTargetTexture)
 * for that one bind.
 */
async function installPostProcessLayerBridge(): Promise<void> {
  const { PostProcessManager } = await import("@babylonjs/core/PostProcesses/postProcessManager.js");
  const { WebGPUEngine } = await import("@babylonjs/core/Engines/webgpuEngine.js");
  type Bind = (this: unknown, wrapper: unknown, face?: number, width?: number, height?: number, full?: boolean, lod?: number, layer?: number) => void;
  const engine = WebGPUEngine.prototype as unknown as { bindFramebuffer: Bind };
  const manager = PostProcessManager.prototype as unknown as {
    _scene: { activeCamera: { outputRenderTarget?: { layerIndex?: number } | null } | null };
    _finalizeFrame(this: unknown, doNotPresent: unknown, target: unknown, ...rest: unknown[]): void;
  };
  let pending: { target: unknown; layer: number } | null = null;
  const bind = engine.bindFramebuffer;
  engine.bindFramebuffer = function (wrapper, face, width, height, full, lod, layer) {
    bind.call(this, wrapper, face, width, height, full, lod, pending !== null && wrapper === pending.target ? pending.layer : layer);
  };
  const finalize = manager._finalizeFrame;
  manager._finalizeFrame = function (this: typeof manager, doNotPresent, target, ...rest) {
    const layer = this._scene.activeCamera?.outputRenderTarget?.layerIndex;
    pending = layer !== undefined && target !== undefined ? { target, layer } : null;
    finalize.call(this, doNotPresent, target, ...rest);
    pending = null;
  };
}

export async function installWebGpuBabylonBridges(): Promise<void> {
  await preloadStandardMaterialShaders(SHADER_LANGUAGE.WGSL);
  await installBitmapFormatBridge();
  await installShaderCompilers();
  await installPostProcessLayerBridge();
}
