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
    entry: {
      bailian: "src/main.ts",
    },
    hash: false,
    minify: true,
    platform: "node",
    banner: "#!/usr/bin/env node\n",
    outputOptions: {
      codeSplitting: false,
    },
    dts: true,
    exports: true,
  },
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {},
});
