import { readdirSync } from "node:fs";
import { join } from "node:path";
import { ossMirrorPlans } from "../lib/binary-release.mjs";
import { mirrorReleaseAssetsToOss, syncStaticFilesToOss } from "../lib/oss-direct-upload.mjs";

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
  // Stable CDN activation is a separate step after all npm tags are verified.
  return result;
}
