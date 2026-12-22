import { expect, test } from "vite-plus/test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import kbConfig from "../tsdown.config.ts";
import memoConfig from "../../bailian-memo-dsh/tsdown.config.ts";

interface CssPlugin {
  name: string;
  resolveId(source: string, importer?: string): string | null;
  load(this: { addWatchFile(path: string): void }, id: string): Promise<string | null>;
}

const configurations = [
  { name: "kb", config: kbConfig, css: "../src/web/BailianCard.module.css" },
  { name: "memo", config: memoConfig, css: "../../bailian-memo-dsh/src/web/MemoCard.module.css" },
];

for (const { name, config, css } of configurations) {
  const plugin = (config as unknown as { plugins: CssPlugin[] }).plugins.find(
    (entry) => entry.name === "dsh-css-modules-inline",
  )!;

  test(`${name}: CSS IDs hide build directories and remain stable without filename collisions`, () => {
    for (const directory of [
      "/Users/example/work",
      "/home/example/work",
      "C:\\Users\\example\\work",
    ]) {
      const first = plugin.resolveId("./Card.module.css", `${directory}/first/index.ts`);
      const second = plugin.resolveId("./Card.module.css", `${directory}/second/index.ts`);
      expect(first).toBe(plugin.resolveId("./Card.module.css", `${directory}/first/index.ts`));
      expect(first).not.toBe(second);
      for (const id of [first, second]) {
        expect(id).toMatch(/^\0dsh-css:\d+-Card\.module\.css\.mjs$/);
        expect(id).not.toMatch(/Users|home|example|[\\/]/);
      }
    }
  });

  test(`${name}: private path mapping preserves CSS compilation, watching and idempotent injection`, async () => {
    const path = fileURLToPath(new URL(css, import.meta.url));
    const id = plugin.resolveId(path)!;
    const watched: string[] = [];
    const source = await plugin.load.call({ addWatchFile: (value) => watched.push(value) }, id);
    expect(watched).toEqual([path]);
    expect(source).not.toContain(path);
    const nodes: { dataset: Record<string, string>; textContent: string }[] = [];
    const sandbox: { document: object; classes?: Record<string, string> } = {
      document: {
        querySelector: () => nodes[0] ?? null,
        createElement: () => ({ dataset: {}, textContent: "" }),
        head: { appendChild: (node: (typeof nodes)[number]) => nodes.push(node) },
      },
    };
    const executable = `(function(){${source!.replace("export default ", "globalThis.classes = ")}})()`;
    runInNewContext(executable, sandbox);
    runInNewContext(executable, sandbox);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.textContent.length).toBeGreaterThan(0);
    expect(Object.keys(sandbox.classes!)).not.toHaveLength(0);
  });
}
