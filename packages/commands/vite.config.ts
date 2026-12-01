import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    globalSetup: "../e2e/src/global-setup.ts",
    setupFiles: ["../e2e/src/iso-root-setup.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  pack: {
    define: { "process.env.BAILIAN_TUI_NATIVE": "undefined" },
    minify: true,
    dts: true,
  },
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {},
});
