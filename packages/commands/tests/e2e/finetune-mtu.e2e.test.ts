import { describe, expect, test } from "vite-plus/test";
import { isDashScopeE2EReady, parseStdoutJson, runCommandE2e, runCommandHelp } from "./helpers.ts";
import { FINETUNE_ROUTES } from "./topic-routes.ts";

describe.skipIf(!isDashScopeE2EReady())("e2e: finetune mtu (offline)", () => {
  test("mtu group lists the spec, instance, and usage commands", async () => {
    const { stderr, exitCode } = await runCommandHelp(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/specs/);
    expect(stderr).toMatch(/instances/);
    expect(stderr).toMatch(/usage/);
  });

  test("instances group lists the lifecycle commands", async () => {
    const { stderr, exitCode } = await runCommandHelp(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "instances",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/list|get|purchase|scale|renew|unsubscribe/);
  });

  test("usage group lists the three query commands", async () => {
    const { stderr, exitCode } = await runCommandHelp(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "usage",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/records|total|summary/);
  });

  test("purchase help exposes required and poll flags", async () => {
    const { stderr, exitCode } = await runCommandHelp(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "instances",
      "purchase",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--spec-code/);
    expect(stderr).toMatch(/--capacity/);
    expect(stderr).toMatch(/--duration/);
    expect(stderr).toMatch(/--billing-cycle/);
    expect(stderr).toMatch(/--follow/);
    expect(stderr).toMatch(/--poll-timeout/);
  });

  test("specs dry-run reports the action", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "specs",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({ action: "finetune.mtu.specs" });
  });

  test("instances list dry-run maps the filters", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "instances",
      "list",
      "--status",
      "active",
      "--spec-code",
      "MTU1",
      "--scope",
      "current",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      action: "finetune.mtu.instances.list",
      status: "active",
      spec_code: "MTU1",
      instance_scope: "current",
    });
  });

  test("instances get dry-run reports the instance id", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "instances",
      "get",
      "--instance-id",
      "mtu-abc123",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      action: "finetune.mtu.instances.get",
      instance_id: "mtu-abc123",
    });
  });

  test("purchase dry-run builds the purchase request without confirmation", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "instances",
      "purchase",
      "--spec-code",
      "MTU1",
      "--capacity",
      "8",
      "--duration",
      "3",
      "--billing-cycle",
      "month",
      "--auto-renewal",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      action: string;
      request: Record<string, unknown>;
      follow: boolean;
      interval: number;
    }>(stdout);
    expect(data.action).toBe("finetune.mtu.instances.purchase");
    expect(data.request).toMatchObject({
      spec_code: "MTU1",
      capacity: 8,
      duration: 3,
      billing_cycle: "month",
      auto_renewal: true,
    });
    expect(data.follow).toBe(false);
    expect(data.interval).toBe(10);
  });

  test("purchase dry-run with --follow plans the poll", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "instances",
      "purchase",
      "--spec-code",
      "MTU1",
      "--capacity",
      "8",
      "--duration",
      "1",
      "--follow",
      "--interval",
      "5",
      "--poll-timeout",
      "600",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ follow: boolean; interval: number; timeout: number }>(stdout);
    expect(data.follow).toBe(true);
    expect(data.interval).toBe(5);
    expect(data.timeout).toBe(600);
  });

  test("purchase rejects a non-integer capacity", async () => {
    const { stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "instances",
      "purchase",
      "--spec-code",
      "MTU1",
      "--capacity",
      "2.5",
      "--duration",
      "1",
      "--dry-run",
    ]);
    expect(exitCode).not.toBe(0);
    expect(stderr).toMatch(/capacity/i);
  });

  test("scale dry-run builds the target capacity", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "instances",
      "scale",
      "--instance-id",
      "mtu-abc123",
      "--target-capacity",
      "16",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      action: "finetune.mtu.instances.scale",
      instance_id: "mtu-abc123",
      request: { target_capacity: 16 },
    });
  });

  test("renew dry-run builds the renewal request", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "instances",
      "renew",
      "--instance-id",
      "mtu-abc123",
      "--duration",
      "1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      action: "finetune.mtu.instances.renew",
      instance_id: "mtu-abc123",
      request: { duration: 1 },
    });
  });

  test("unsubscribe dry-run does not require confirmation", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "instances",
      "unsubscribe",
      "--instance-id",
      "mtu-abc123",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      action: "finetune.mtu.instances.unsubscribe",
      instance_id: "mtu-abc123",
    });
  });

  test("usage records dry-run maps the filters", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "usage",
      "records",
      "--spec-code",
      "MTU1",
      "--status",
      "completed",
      "--page",
      "2",
      "--page-size",
      "10",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      action: "finetune.mtu.usage.records",
      query_type: "records",
      spec_code: "MTU1",
      status: "completed",
      page_no: 2,
      page_size: 10,
    });
  });

  test("usage total requires --spec-code", async () => {
    const { stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "usage",
      "total",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode).not.toBe(0);
    expect(stderr).toMatch(/spec-code/i);
  });

  test("usage summary dry-run reports the query type", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "mtu",
      "usage",
      "summary",
      "--charge-type",
      "mtu_postpaid",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      action: "finetune.mtu.usage.summary",
      query_type: "summary",
      charge_type: "mtu_postpaid",
    });
  });
});
