import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { test, expect } from "vite-plus/test";
import { journey, liveBudget } from "./helpers.ts";

// Opt in independently of the existing live suite. Each mode uses a fresh entity.
test.skipIf(process.env.BAILIAN_MEMORY_SYNC_EVAL !== "1")(
  "S6 preview, sync, recall and repeat the same archive with both extraction modes",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "memory-archive-"));
    const marker = "青竹" + randomUUID().slice(0, 8);
    const preference = "请记住我长期偏好无糖茉莉花茶。";
    const rule = "在" + marker + "项目中，每次发布前都要复核配置，仅文档变更可以跳过复核。";
    const queries = [
      "我长期偏好喝什么茶？",
      marker + "项目中哪些变更可以跳过发布前复核？",
      "紧急回滚需要几个人签字？",
      "我的宠物叫什么名字？",
    ];
    try {
      await writeFile(join(directory, "preferences.txt"), preference);
      await writeFile(
        join(directory, "project.md"),
        "# 发布规则\n" +
          rule +
          "\n\n" +
          Array.from(
            { length: 22 },
            (_, i) => "第" + (i + 1) + "项配置需要记录复核人、复核日期和对应的变更范围。",
          ).join("\n") +
          "\n紧急回滚也要复核，并须两人签字。",
      );
      await writeFile(join(directory, "archive.txt"), preference);
      const failures: unknown[] = [];
      for (const extract of [false, true]) {
        await journey(extract ? "S6-extract" : "S6-direct", async (fixture) => {
          const preview = await fixture.syncDirectory(directory, extract, true);
          expect(preview.summary.attempted_adds).toBe(0);
          if (extract) expect(preview.summary.planned_adds).toBe(3);
          else expect(preview.summary.planned_adds).toBeGreaterThan(3);
          const rounds = [];
          for (let round = 0; round < 2; round++) {
            const submitted = await fixture.syncDirectory(directory, extract, false);
            expect(submitted.summary.attempted_adds).toBe(preview.summary.planned_adds);
            expect(submitted.items.every((item) => item.event_id)).toBe(true);
            const nodes = await fixture.list();
            const searches = [];
            for (const query of queries)
              searches.push({ query, hits: await fixture.search(query) });
            rounds.push({ round: round + 1, submitted, nodes, searches });
            await writeFile(
              join(fixture.outputDir, "comparison.json"),
              JSON.stringify(rounds, null, 2),
            );
          }
          // Record both rounds even if a recall assertion fails.
          for (const { nodes, searches } of rounds) {
            expect(nodes.some((node) => node.content.includes(marker))).toBe(true);
            expect(searches[0].hits.some((node) => node.content.includes("茉莉"))).toBe(true);
            expect(searches[1].hits.some((node) => node.content.includes("文档"))).toBe(true);
          }
        }).catch((error: unknown) => failures.push(error));
      }
      if (failures.length)
        throw new AggregateError(failures, "Memory sync recall evaluation failed");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  2 * liveBudget,
);
