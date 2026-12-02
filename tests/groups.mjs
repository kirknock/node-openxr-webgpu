// Test groups for nodexr-test (@kirknock/node-openxr-core).
export const GROUPS = {
  pure: ["tests/xr-layer-smoke.ts"],
  webgpu: ["tests/headless-smoke.ts", "tests/vk-wrap-smoke.ts", "src/tools/probe-webgpu-xr.ts --frames 60 --verify-pixels"],
};
