import { randomUUID } from "node:crypto";
import type {
  MemoryLibrary,
  MemoryLibraryList,
  MemoryRule,
  MemoryRuleList,
  MemoryEntity,
  MemoryEntityList,
} from "bailian-cli-core";
import { describe, expect, test } from "vite-plus/test";
import { eventually, journey, liveBudget, liveEnabled } from "./helpers.ts";

describe.skipIf(!liveEnabled())("Memory management on the workspace gateway", () => {
  test(
    "J9 save and recall a travel preference with a custom rule",
    async () =>
      journey("J9", async (fixture) => {
        const library = await fixture.createLibrary("旅行偏好");
        const rules = () =>
          fixture.command<MemoryRuleList>("rule list", ["rule", "list", ...fixture.libraryArgs]);
        expect((await rules()).memory_projects).toContainEqual(
          expect.objectContaining({
            memory_library_id: library.memory_library_id,
            is_default: true,
            memory_type: "observation",
          }),
        );
        const rule = await fixture.createRule("从旅行对话抽取交通偏好", [
          "--instruction-type",
          "custom",
          "--custom-instruction",
          "记录用户明确提到的偏好，保留列车名称和编号。",
        ]);
        expect((await rules()).memory_projects).toContainEqual(
          expect.objectContaining({
            project_id: rule.project_id,
            memory_library_id: library.memory_library_id,
          }),
        );
        const marker = "T" + Date.now().toString().slice(-7);
        await fixture.add("请长期记住，我出差时最喜欢乘坐的列车是" + marker + "次列车。");
        const rows = await eventually(
          () => fixture.list(),
          (nodes) => nodes.some((node) => node.content.includes(marker)),
          "listed train preference",
        );
        const target = rows.find((node) => node.content.includes(marker))!;
        await eventually(
          () => fixture.search("我出差时最喜欢哪趟列车？"),
          (nodes) => nodes.some((node) => node.memory_node_id === target.memory_node_id),
          "same node recalled",
        );
      }),
    liveBudget,
  );

  test(
    "J10 update the selected library and rule and verify both changes",
    async () =>
      journey("J10", async (fixture) => {
        const purpose = "booking-" + randomUUID().slice(0, 8);
        const library = await fixture.createLibrary(purpose);
        const target = await fixture.createRule("航班偏好");
        const control = await fixture.createRule("酒店偏好", ["--auto-refresh", "true"]);
        const libs = await fixture.command<MemoryLibraryList>("library list by purpose", [
          "library",
          "list",
          "--keyword",
          purpose,
        ]);
        const chosen = libs.memory_libraries.find((lib) => lib.description === purpose)!;
        expect(chosen.memory_library_id).toBe(library.memory_library_id);
        const scope = ["--library-id", chosen.memory_library_id];
        const newPurpose = purpose + "-international";
        await fixture.command("update library description", [
          "library",
          "update",
          ...scope,
          "--description",
          newPurpose,
        ]);
        await eventually(
          () =>
            fixture.command<MemoryLibrary>("read updated library", ["library", "get", ...scope]),
          (result) =>
            result.memory_library_id === chosen.memory_library_id &&
            result.description === newPurpose,
          "updated library description",
        );
        const rules = await fixture.command<MemoryRuleList>("choose by description", [
          "rule",
          "list",
          ...scope,
        ]);
        const selected = rules.memory_projects.find(
          (result) => result.description === target.description,
        )!;
        expect(selected.project_id).toBe(target.project_id);
        expect(
          rules.memory_projects.find((result) => result.description === control.description)
            ?.project_id,
        ).toBe(control.project_id);
        await fixture.command("update chosen rule", [
          "rule",
          "update",
          ...scope,
          "--project-id",
          selected.project_id,
          "--description",
          "国际航班座位偏好",
          "--auto-refresh",
          "false",
        ]);
        const get = (id: string) =>
          fixture.command<MemoryRule>("verify rule", ["rule", "get", ...scope, "--project-id", id]);
        await eventually(
          () => get(selected.project_id),
          (rule) =>
            rule.project_id === target.project_id &&
            rule.description === "国际航班座位偏好" &&
            rule.auto_refresh === false,
          "updated rule description and refresh setting",
        );
        expect(await get(control.project_id)).toMatchObject({
          description: "酒店偏好",
          auto_refresh: true,
        });
      }),
    liveBudget,
  );

  test(
    "J11 locate a user’s own memory through library stats and entities",
    async () =>
      journey("J11", async (fixture) => {
        const library = await fixture.createLibrary("按用户排查偏好");
        const stats = () =>
          fixture.command<MemoryLibrary>("library statistics", [
            "library",
            "get",
            ...fixture.libraryArgs,
            "--statistics",
          ]);
        expect((await stats()).memory_entity_count).toBe(0);
        await fixture.createRule("旅客偏好");
        const other = "journey-" + randomUUID();
        const first = "旅店" + randomUUID().slice(0, 8),
          second = "旅店" + randomUUID().slice(0, 8);
        await fixture.add("用户喜欢" + first, { direct: true });
        await fixture.add("用户喜欢" + second, { direct: true, userId: other });
        await eventually(
          stats,
          (result) => result.memory_entity_count === 2,
          "both entities counted",
        );
        const found = await eventually(
          () =>
            fixture.command<MemoryEntityList>("entity keyword", [
              "entity",
              "list",
              ...fixture.libraryArgs,
              "--entity-type",
              "user",
              "--keyword",
              fixture.userId,
            ]),
          (result) => result.memory_entities.some((entity) => entity.entity_id === fixture.userId),
          "target entity",
        );
        expect(found.memory_entities.map((entity) => entity.entity_id)).toEqual([fixture.userId]);
        const entity = await fixture.command<MemoryEntity>("entity get", [
          "entity",
          "get",
          ...fixture.libraryArgs,
          "--entity-id",
          found.memory_entities[0]!.entity_id,
        ]);
        expect(entity).toMatchObject({
          memory_library_id: library.memory_library_id,
          entity_id: fixture.userId,
          type: "user",
        });
        const own = await eventually(
          () => fixture.list(entity.entity_id),
          (nodes) => nodes.some((node) => node.content.includes(first)),
          "target user's marker",
        );
        expect(own.some((node) => node.content.includes(second))).toBe(false);
        await eventually(
          () => fixture.list(other),
          (nodes) => nodes.some((node) => node.content.includes(second)),
          "other user's marker",
        );
      }),
    liveBudget,
  );

  test(
    "J12 preview and retire one rule while keeping the control",
    async () =>
      journey("J12", async (fixture) => {
        await fixture.createLibrary("下线验收");
        const target = await fixture.createRule("待下线");
        const control = await fixture.createRule("保留的对照");
        const args = [...fixture.libraryArgs, "--project-id", target.project_id];
        expect(
          await fixture.command("preview rule delete", ["rule", "delete", ...args, "--dry-run"]),
        ).toMatchObject({ method: "DELETE" });
        expect(await fixture.command("verify preview", ["rule", "get", ...args])).toMatchObject({
          project_id: target.project_id,
        });
        await fixture.deleteRule(target.project_id);
        await eventually(
          () =>
            fixture.command<MemoryRuleList>("rule list", ["rule", "list", ...fixture.libraryArgs]),
          (result) => !result.memory_projects.some((item) => item.project_id === target.project_id),
          "rule disappears",
        );
        expect(
          await fixture.command("verify control", [
            "rule",
            "get",
            ...fixture.libraryArgs,
            "--project-id",
            control.project_id,
          ]),
        ).toMatchObject({ project_id: control.project_id });
      }),
    liveBudget,
  );
});
