# @kirknock/node-openxr-webgpu

[![CI](https://github.com/kirknock/node-openxr-webgpu/actions/workflows/ci.yml/badge.svg)](https://github.com/kirknock/node-openxr-webgpu/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@kirknock/node-openxr-webgpu)](https://www.npmjs.com/package/@kirknock/node-openxr-webgpu)

The WebGPU renderer: `startNodeXRWebGPU()` (`platform.ts`), Dawn's
`navigator.gpu` on the device OpenXR created (`dawn.ts`), a Vulkan session
with one array-layer swapchain (`native/`), and `XRGPUBinding` on IWER
(`xr/`). Rendering is zero-copy into the OpenXR Vulkan swapchain
(`XR_KHR_vulkan_enable2`). Without a session, `startHeadlessWebGPU()`
(`headless.ts`) gives Babylon.js WebGPU on Dawn's own device, with
`readPixels()`, for tests and tools. Tool: `probe-webgpu-xr`.

Linux x64 (glibc) only: needs a Vulkan driver, the patched `dawn.node` from
[`@kirknock/node-openxr-dawn`](https://www.npmjs.com/package/@kirknock/node-openxr-dawn)
and, for XR sessions, an OpenXR runtime.

## Install

```bash
npm install @kirknock/node-openxr-webgpu @kirknock/node-openxr-core @kirknock/node-openxr-dawn @babylonjs/core@9.33.2 iwer@2.7.0 koffi@2.16.3
```

`@kirknock/node-openxr-dawn` is an optional peer dependency: the package
loads without it, but WebGPU runs fail.

Modules are imported by path, e.g.
`@kirknock/node-openxr-webgpu/platform.js`.

## Development

```bash
npm ci
npm run build          # dist/
npm run lint && npm run typecheck
npm run test:pure      # WebXR Layers + XRGPUBinding on IWER with a mock GPUDevice; runs anywhere
npm run test:webgpu    # patched Dawn, a Vulkan device and a live OpenXR runtime (XR_RUNTIME_JSON)
npm run push           # build + yalc push to local consumers
```

Tests run on the `nodexr-test` runner from
[`@kirknock/node-openxr-core`](https://www.npmjs.com/package/@kirknock/node-openxr-core).

## Releasing

Bump `version` in `package.json`, commit, then push a matching tag:

```bash
npm version patch    # or minor / major / prerelease --preid beta
git push --follow-tags
```

The `Release` workflow checks the tag, lints, runs the pure tests and the
Dawn wrap smoke on Mesa lavapipe, publishes to npm via trusted publishing
(with provenance) and creates a GitHub release with the tarball attached.

## License

MIT
