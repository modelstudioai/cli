/**
 * Publish binary release assets to OSS through the FC release channel:
 * the runner no longer holds any OSS credentials. Flow:
 *
 *   release-prepare  → FC verifies the GitHub OIDC token, whitelist-checks the
 *                      keys and returns presigned OSS PUT URLs (30 min expiry)
 *   direct PUT       → the runner uploads each artifact straight to OSS
 *                      (the runner→OSS path proven stable by the old design);
 *                      expired signatures are re-issued for the remaining
 *                      files instead of retrying a dead URL
 *   release-finalize → FC HEAD-reconciles every object against the local byte
 *                      size and, for stable releases, maintains
 *                      `<prefix>/manifest.json` + `<prefix>/latest.json`
 *                      behind the same newer-version guard as before
 *
 * The FC side lives in the bailian-docs-llm-wiki-crawl function
 * (release-prepare / release-finalize actions); OSS access there uses the
 * function role's STS credentials, so no AK/SK exists in this repo or in
 * GitHub Secrets anymore.
 *
 * Gating / failure model:
 *   - FC_TRIGGER_URL unset → warn + no-op (npm/GitHub publish still succeed).
 *     The URL is the shared repo variable also used by publish-skills (same
 *     FC function; actions are routed by URL path), so the channel is ON
 *     whenever the FC function is reachable — deploy the FC release flows
 *     before merging release tooling changes.
 *   - Enabled but no OIDC token available → THROW (misconfigured CI must fail
 *     loudly instead of silently skipping the OSS mirror).
 *   - Any prepare/upload/finalize failure THROWS and fails the release step —
 *     re-running the workflow is safe: binary-release reuses published GitHub
 *     bytes verbatim, and OSS uploads overwrite with the same approved bytes.
 *
 * Environment variables:
 *   FC_TRIGGER_URL       —— FC HTTP trigger base URL (repo Settings → Variables)
 *   FC_RELEASE_AUDIENCE  —— OIDC audience requested from GitHub and verified
 *                           by FC (must match FC-side RELEASE_OIDC_AUD)
 *   ACTIONS_ID_TOKEN_REQUEST_TOKEN / ACTIONS_ID_TOKEN_REQUEST_URL
 *                          —— injected by GitHub Actions when the job has
 *                             `permissions: id-token: write`
 */
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";

const MAX_RETRIES = 20;
const ATTEMPT_TIMEOUT_MS = 600_000;
const RETRY_BACKOFF_CAP_MS = 10_000;
/** Bounded rounds of re-signing when presigned URLs expire mid-upload. */
const PRESIGN_REFRESH_ROUNDS = 3;

function retryDelayMs(failedAttempt) {
  return Math.min(1000 * 2 ** (failedAttempt - 1), RETRY_BACKOFF_CAP_MS);
}

/**
 * Resolve the FC release channel context; null when the channel is disabled.
 * Reuses the shared FC_TRIGGER_URL (the same function already serves
 * publish-skills; actions are routed by URL path).
 */
function fcContext() {
  const triggerUrl = process.env.FC_TRIGGER_URL?.trim();
  if (!triggerUrl) return null;
  return {
    triggerUrl: triggerUrl.replace(/\/+$/, ""),
    audience: process.env.FC_RELEASE_AUDIENCE?.trim() || "",
  };
}

function contentTypeFor(name) {
  if (name.endsWith(".md")) return "text/markdown; charset=utf-8";
  if (name.endsWith(".tar.gz") || name.endsWith(".tgz")) return "application/gzip";
  if (name.endsWith(".zip")) return "application/zip";
  if (name.endsWith(".json")) return "application/json";
  return "application/octet-stream";
}

/**
 * Fetch a GitHub Actions OIDC token for this job. Requires
 * `permissions: id-token: write` on the calling job; throws when the channel
 * is enabled but no token can be obtained (CI misconfiguration).
 */
async function fetchOidcToken(audience) {
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  if (!requestToken || !requestUrl) {
    throw new Error(
      "FC release channel enabled but no OIDC token available; " +
        "ensure the workflow job declares `permissions: id-token: write`",
    );
  }
  const separator = requestUrl.includes("?") ? "&" : "?";
  const url = audience
    ? `${requestUrl}${separator}audience=${encodeURIComponent(audience)}`
    : requestUrl;
  const res = await fetch(url, {
    headers: { Authorization: `bearer ${requestToken}` },
    signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`GitHub OIDC token request failed: HTTP ${res.status}`);
  }
  const body = await res.json();
  if (typeof body?.value !== "string" || !body.value) {
    throw new Error("GitHub OIDC token request returned no token value");
  }
  return body.value;
}

/**
 * Call an FC release action with a fresh OIDC token for every attempt. Retries
 * transient network failures; throws on HTTP errors and on `success: false`
 * responses (FC returns structured errors, e.g. OIDC verification failures).
 */
async function fcCall(ctx, action, payload, maxRetries = MAX_RETRIES) {
  for (let attempt = 1; ; attempt++) {
    try {
      const token = await fetchOidcToken(ctx.audience);
      const res = await fetch(`${ctx.triggerUrl}/${action}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.success) {
        const reason = body?.error || `HTTP ${res.status}`;
        throw new Error(
          `FC ${action} failed: ${reason}${body?.status ? ` (status ${body.status})` : ""}`,
        );
      }
      return body;
    } catch (error) {
      // Structured FC errors (auth/whitelist/reconcile) are final; only retry
      // raw network failures, which surface as TypeError "fetch failed".
      const isNetworkError =
        error instanceof TypeError || /fetch failed|timeout/i.test(error.message);
      if (attempt > maxRetries || !isNetworkError) throw error;
      const delay = retryDelayMs(attempt);
      process.stdout.write(
        `  [fc] retry ${attempt}/${maxRetries} for ${action} in ${delay}ms (${error.message})\n`,
      );
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/**
 * Run async task factories with a bounded concurrency pool.
 * Returns results in the same order as the input tasks array.
 *
 * @template T
 * @param {Array<() => Promise<T>>} tasks
 * @param {number} limit
 * @returns {Promise<T[]>}
 */
async function runWithConcurrency(tasks, limit) {
  const results = Array.from({ length: tasks.length });
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < tasks.length) {
      const currentIndex = nextIndex++;
      results[currentIndex] = await tasks[currentIndex]();
    }
  }

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/** PUT a local file to a presigned URL with exponential-backoff retries. */
async function putWithRetry({ putUrl, contentType, body }, maxRetries = MAX_RETRIES) {
  for (let attempt = 1; ; attempt++) {
    try {
      // Only Content-Type was signed by FC; sending extra canonical headers
      // (e.g. Content-MD5) would break the OSS signature.
      const res = await fetch(putUrl, {
        method: "PUT",
        ...(maxRetries === 0 ? { redirect: "error" } : {}),
        headers: { "Content-Type": contentType },
        body,
        signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} ${text.slice(0, 200)}`);
      }
      return;
    } catch (error) {
      // An expired presigned URL can never succeed on retry; surface it so
      // uploadViaFc re-signs the remaining files with a fresh release-prepare.
      if (/request has expired/i.test(error.message)) {
        error.presignExpired = true;
        throw error;
      }
      if (attempt > maxRetries) throw error;
      const delay = retryDelayMs(attempt);
      process.stdout.write(
        `  [oss] retry ${attempt}/${maxRetries} in ${delay}ms (${error.message})\n`,
      );
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

// Validate the complete response before the first PUT. Never log presigned URLs.
// Some OSS signers return HTTP URLs. Upgrade only the fixed public origin,
// preserving the signed path, query string and original Content-Type bytes.
export function normalizeTickets(prefix, pending, tickets) {
  function reject(field) {
    throw new Error("FC release-prepare: invalid " + field);
  }
  if (!Array.isArray(tickets) || tickets.length !== pending.length) reject("count");
  const byKey = new Map();
  for (const item of tickets) {
    if (typeof item?.key !== "string" || byKey.has(item.key)) reject("duplicate or missing key");
    byKey.set(item.key, item);
  }
  const normalizeType = (v) =>
    typeof v === "string"
      ? v
          .toLowerCase()
          .replace(/\s*;\s*/g, ";")
          .replace(/\s*=\s*/g, "=")
      : "";
  const result = pending.map(({ job }, index) => {
    const key = [prefix, job.tag, job.name].filter(Boolean).join("/");
    const item = byKey.get(key);
    if (!item) reject("object key");
    byKey.delete(key);
    const type = contentTypeFor(job.name);
    if (normalizeType(item.contentType) !== normalizeType(type)) reject("content type");
    if (
      typeof item.putUrl !== "string" ||
      !/^https?:\/\//i.test(item.putUrl) ||
      !URL.canParse(item.putUrl)
    )
      reject("URL");
    const url = new URL(item.putUrl);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.host !== "bailian-wiki.oss-cn-hangzhou.aliyuncs.com" ||
      url.username ||
      url.password ||
      url.hash
    )
      reject("OSS origin");
    if (url.pathname !== "/" + key) reject("signed object path");
    if (url.protocol === "http:") console.log("FC release-prepare: using HTTPS for legacy scheme");
    if (item.key !== tickets[index].key)
      console.log("FC release-prepare: matched by key instead of slot");
    if (item.contentType !== type) console.log("FC release-prepare: equivalent signed media type");
    return { ...item, putUrl: item.putUrl.replace(/^http:/i, "https:") };
  });
  return result;
}

/**
 * Shared upload pipeline for release assets and static files:
 * prepare (presign) → direct PUT → finalize (FC-side HEAD reconcile).
 * Expired presigned URLs trigger a fresh release-prepare for the remaining
 * files (bounded by PRESIGN_REFRESH_ROUNDS); other failures throw immediately.
 *
 * @param {{
 *   ctx: { triggerUrl: string, audience: string },
 *   prefix: "release" | "static",
 *   jobs: Array<{ path: string, tag: string, name: string }>,
 *   label: string,
 * }} params
 */
async function uploadViaFc({ ctx, prefix, jobs, label, maxRetries }) {
  const uploads = Array.from({ length: jobs.length });
  let pending = jobs.map((job, index) => ({ job, index }));

  for (let round = 1; pending.length > 0; round++) {
    if (round > PRESIGN_REFRESH_ROUNDS) {
      throw new Error(
        `OSS presigned URLs kept expiring after ${PRESIGN_REFRESH_ROUNDS} rounds for: ${pending
          .map(({ job }) => job.name)
          .join(", ")}`,
      );
    }
    const prepare = await fcCall(
      ctx,
      "release-prepare",
      {
        files: pending.map(({ job }) => ({
          prefix,
          tag: job.tag,
          name: job.name,
          contentType: contentTypeFor(job.name),
        })),
      },
      maxRetries,
    );
    let tickets = prepare.uploads ?? [];
    if (tickets.length !== pending.length) {
      throw new Error(
        `FC release-prepare returned ${tickets.length} URL(s) for ${pending.length} file(s)`,
      );
    }

    if (maxRetries === 0) tickets = normalizeTickets(prefix, pending, tickets);

    const results = await runWithConcurrency(
      pending.map(({ job, index }, slot) => async () => {
        const startedAt = Date.now();
        try {
          const body = readFileSync(job.path);
          await putWithRetry(
            {
              putUrl: tickets[slot].putUrl,
              contentType: tickets[slot].contentType,
              body,
            },
            maxRetries,
          );
          process.stdout.write(
            `  [oss] ok ${tickets[slot].key} (${(body.length / 1024 / 1024).toFixed(1)}MB, ${Date.now() - startedAt}ms)\n`,
          );
          return { ok: true, index, key: tickets[slot].key };
        } catch (error) {
          process.stdout.write(`  [oss] FAIL ${tickets[slot].key}: ${error.message}\n`);
          return { ok: false, index, key: tickets[slot].key, error };
        }
      }),
      4,
    );

    const expired = [];
    for (const result of results) {
      if (result.ok) {
        uploads[result.index] = { key: result.key };
        continue;
      }
      if (maxRetries === 0 || !result.error.presignExpired) {
        throw new Error(`OSS upload failed for ${result.key}: ${result.error.message}`);
      }
      expired.push(pending.find((entry) => entry.index === result.index));
    }
    pending = expired;
    if (pending.length > 0) {
      process.stdout.write(
        `  [oss] ${pending.length} presigned URL(s) expired; re-signing remaining file(s) (round ${round + 1}/${PRESIGN_REFRESH_ROUNDS})\n`,
      );
    }
  }

  // HEAD byte-size reconciliation now happens FC-side (it holds the only OSS
  // credentials); the runner reports local sizes as ground truth.
  await fcCall(
    ctx,
    "release-finalize",
    {
      files: jobs.map((job, index) => ({ key: uploads[index].key, size: statSync(job.path).size })),
    },
    maxRetries,
  );
  process.stdout.write(
    `${label} reconcile ok: ${jobs.length}/${jobs.length} object(s) verified by FC\n`,
  );
}

/**
 * Upload release assets to OSS under `<release-prefix>/<tag>/<basename>` via
 * the FC channel. Throws on any prepare/upload/finalize failure.
 *
 * @param {{
 *   plans: Array<{ tag: string, paths: string[] }>,
 *   dryRun?: boolean,
 * }} options `paths` may be bare basenames in dry-run planning mode.
 * @returns {Promise<{ uploaded: number, skipped: boolean }>}
 */
export async function mirrorReleaseAssetsToOss({
  plans,
  dryRun = false,
  maxRetries = MAX_RETRIES,
}) {
  const ctx = fcContext();
  if (!ctx) {
    process.stdout.write("\n[warn] FC_TRIGGER_URL unset; skip the OSS release channel entirely\n");
    return { uploaded: 0, skipped: true };
  }

  // An empty tag means the object lives at the prefix root (rolling manifests).
  const jobs = plans.flatMap(({ tag, paths }) =>
    paths.map((path) => ({ path, tag, name: basename(path) })),
  );
  if (jobs.length === 0) return { uploaded: 0, skipped: true };

  process.stdout.write(`\n==> OSS upload via FC: ${jobs.length} object(s) → ${ctx.triggerUrl}\n`);

  if (dryRun) {
    for (const job of jobs) {
      process.stdout.write(
        `[dry-run] presign+PUT <release>/${[job.tag, job.name].filter(Boolean).join("/")}\n`,
      );
    }
    process.stdout.write(`[dry-run] finalize (FC HEAD size reconcile) ${jobs.length} object(s)\n`);
    return { uploaded: 0, skipped: false };
  }

  await uploadViaFc({ ctx, prefix: "release", jobs, maxRetries, label: "release" });
  return { uploaded: jobs.length, skipped: false };
}

/**
 * Maintain the STABLE pointers at the prefix root: FC rewrites
 * `manifest.json` and the rolling `latest.json` when `tag` is a newer version
 * than the current manifest (newer-version guard lives FC-side now).
 *
 * @param {{
 *   tag: string,
 *   channelJsonPath?: string | null,
 *   dryRun?: boolean,
 * }} options `channelJsonPath` is required outside dry-run.
 * @returns {Promise<{ updated: boolean, latest: string | null }>}
 */
export async function maintainReleaseManifest({
  tag,
  channelJsonPath = null,
  dryRun = false,
  maxRetries = MAX_RETRIES,
  strict = false,
}) {
  const ctx = fcContext();
  if (!ctx) {
    process.stdout.write("[info] FC_TRIGGER_URL unset; skip manifest.json maintenance\n");
    return { updated: false, latest: null };
  }

  if (dryRun) {
    process.stdout.write(
      `[dry-run] manifest: FC release-finalize rewrites manifest.json + latest.json from ${channelJsonPath ?? "<rolling manifest>"} when ${tag} > latest\n`,
    );
    return { updated: false, latest: null };
  }
  if (!channelJsonPath) {
    throw new Error("maintainReleaseManifest requires channelJsonPath outside dry-run");
  }

  const body = JSON.parse(readFileSync(channelJsonPath, "utf-8"));
  const result = await fcCall(
    ctx,
    "release-finalize",
    {
      files: [],
      manifest: { tag, body },
    },
    maxRetries,
  );
  if (strict) {
    if (typeof result.manifestUpdated !== "boolean")
      throw new Error("Ambiguous stable finalize result");
    // Legacy servers may omit latest after a successful advance.
    if (!result.manifestUpdated || result.latest != null) {
      const parse = (value) => {
        if (
          typeof value !== "string" ||
          !/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)
        )
          throw new Error("Invalid stable finalize version");
        return value.replace(/^v/, "").split(".").map(BigInt);
      };
      const actual = parse(result.latest),
        desired = parse(tag);
      const index = desired.findIndex((part, i) => part !== actual[i]);
      if (index >= 0 && (result.manifestUpdated || actual[index] < desired[index]))
        throw new Error("Inconsistent stable finalize version");
    }
  }
  if (result.manifestUpdated) {
    process.stdout.write(`manifest.json → latest=${result.latest ?? tag}\n`);
    process.stdout.write(`latest.json → ${result.latest ?? tag}\n`);
  } else {
    process.stdout.write(`manifest unchanged: latest=${result.latest} is not older than ${tag}\n`);
  }
  return { updated: Boolean(result.manifestUpdated), latest: result.latest ?? null };
}

/**
 * Sync a list of local files to OSS under `<static-prefix>/<basename>` via
 * the FC channel. Generic utility for any repo files that need to be mirrored
 * to the static prefix (changelogs today; docs, banners, etc. in the future).
 *
 * Gating: FC_TRIGGER_URL unset → warn + no-op.
 *
 * @param {{
 *   filePaths: string[],
 *   dryRun?: boolean,
 * }} options
 * @returns {Promise<{ uploaded: number, skipped: boolean }>}
 */
export async function syncStaticFilesToOss({
  filePaths,
  dryRun = false,
  maxRetries = MAX_RETRIES,
}) {
  const ctx = fcContext();
  if (!ctx) {
    process.stdout.write("\n[warn] FC_TRIGGER_URL unset; skip static-files sync to OSS\n");
    return { uploaded: 0, skipped: true };
  }

  const jobs = filePaths.map((path) => ({ path, tag: "", name: basename(path) }));
  if (jobs.length === 0) return { uploaded: 0, skipped: true };

  process.stdout.write(
    `\n==> OSS static-files sync via FC: ${jobs.length} file(s) → ${ctx.triggerUrl}\n`,
  );

  if (dryRun) {
    for (const job of jobs) {
      process.stdout.write(`[dry-run] presign+PUT <static>/${job.name}\n`);
    }
    return { uploaded: 0, skipped: false };
  }

  await uploadViaFc({ ctx, prefix: "static", jobs, maxRetries, label: "static-files" });
  return { uploaded: jobs.length, skipped: false };
}
