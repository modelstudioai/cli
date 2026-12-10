import { readdirSync } from "node:fs";
import { join } from "node:path";
import { ossMirrorPlans } from "../lib/binary-release.mjs";
import {
  mirrorReleaseAssetsToOss,
  syncStaticFilesToOss,
  maintainReleaseManifest,
} from "../lib/oss-direct-upload.mjs";

// The caller authenticates and verifies the complete bundle before reserving this delivery.
export async function deliverLegacyOss(bundle, plan, dryRun = false) {
  if (!dryRun && !process.env.FC_TRIGGER_URL?.trim())
    throw new Error("Full delivery requires FC_TRIGGER_URL");
  const dir = join(bundle, "native");
  const plans = ossMirrorPlans({
    dir,
    version: plan.version,
    mode: plan.mode,
    files: readdirSync(dir),
  });
  const options = { dryRun, maxRetries: 0 };
  await syncStaticFilesToOss({
    ...options,
    filePaths: ["CHANGELOG.md", "CHANGELOG.zh.md"].map((name) => join(bundle, name)),
  });
  const result = await mirrorReleaseAssetsToOss({ ...options, plans });
  if (!dryRun && result.skipped) throw new Error("Required OSS delivery skipped");
  if (plan.mode === "stable" && !result.skipped) {
    await maintainReleaseManifest({
      ...options,
      strict: true,
      tag: plan.tag,
      channelJsonPath: join(dir, "latest.json"),
    });
  }
  return result;
}
