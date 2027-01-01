import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    setupFiles: ["./tests/setup-env.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  pack: [
    {
      entry: {
        index: "src/index.ts",
      },
      hash: false,
      minify: false,
      platform: "node",
      dts: true,
    },
    {
      entry: {
        pctx: "src/cli/main.ts",
      },
      hash: false,
      minify: true,
      platform: "node",
      banner: "#!/usr/bin/env node\n",
      deps: {
        alwaysBundle: ["bailian-cli-core"],
      },
      outputOptions: {
        codeSplitting: false,
      },
      dts: false,
    },
  ],
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {},
});
