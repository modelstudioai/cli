import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALL_PACKAGES, tarballFileName } from "../lib/packages.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Every native non-CAS command needs a single-use grant. An ambiguous command
// can be confirmed by observation, but cannot be issued again under that grant.
export async function advance(service, identity, key, expected, observe, apply) {
  const before = await observe();
  const grant = await service.reserve(identity, key, expected, before);
  assert.equal(grant.key, key);
  assert.equal(grant.expected, expected);
  if (before !== expected) {
    assert.equal(grant.issue, true, "Pending promotion requires authoritative reconciliation");
    assert.deepEqual(grant.predecessor, before);
    let cause;
    try {
      await apply(grant);
    } catch (error) {
      cause = error;
    }
    if ((await observe()) !== expected) throw cause ?? Error("Promotion not confirmed: " + key);
  }
  await service.confirm(identity, key, expected, grant.id);
}

export function compareVersion(mode, current, desired) {
  if (current === null || current === desired) return;
  if (mode === "stable") {
    const parse = (s) => {
      assert.match(s, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
      return s.split(".").map(BigInt);
    };
    const a = parse(current),
      b = parse(desired),
      index = a.findIndex((x, i) => x !== b[i]);
    assert.ok(index >= 0 && a[index] < b[index], "Stable pointer would regress");
  } else {
    const stamp = (s) => {
      const m = /^0\.0\.0-beta-[a-f0-9]{7}-(\d{12})$/.exec(s);
      assert.ok(m);
      return m[1];
    };
    assert.ok(stamp(current) < stamp(desired), "Channel pointer is newer or ambiguous");
  }
}

export async function promoteNpm(service, id, plan, dir, planOnly = false) {
  const registry = "https://registry.npmjs.org/";
  for (const { name } of ALL_PACKAGES) {
    const file = tarballFileName(name, plan.version);
    const bytes = readFileSync(join(dir, "npm", file));
    assert.equal(sha(bytes), plan.files["npm/" + file]);
    const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
    const observe = async () => {
      const result = await fetch(registry + encodeURIComponent(name), { cache: "no-store" });
      assert.ok(result.ok);
      const data = await result.json();
      assert.equal(data.versions[plan.version]?.dist.integrity, integrity);
      const value = data["dist-tags"][plan.distTag] ?? null;
      compareVersion(plan.mode, value, plan.version);
      return value;
    };
    if (planOnly) {
      await service.reserve(id, "npm/" + name + "/" + plan.distTag, plan.version, await observe());
      continue;
    }
    await advance(service, id, "npm/" + name + "/" + plan.distTag, plan.version, observe, () => {
      execFileSync(
        "npm",
        ["dist-tag", "add", name + "@" + plan.version, plan.distTag, "--registry", registry],
        { stdio: "inherit" },
      );
    });
  }
}

// The backend must enforce capabilities before accepting a release. Joint stable
// publication uses a single committed generation for both public readers.
export async function promoteOss(service, id, plan, dir) {
  if (plan.mode === "stable") {
    const bytes = readFileSync(join(dir, "native/latest.json"));
    const expected = sha(bytes);
    assert.equal(expected, plan.files["native/latest.json"]);
    const observe = async () => {
      const pair = await service.readStablePair();
      if (pair === null) return null;
      assert.equal(pair.latestGeneration, pair.manifestGeneration, "Split stable generation");
      assert.equal(pair.latestVersion, pair.manifestVersion);
      compareVersion("stable", pair.latestVersion, plan.version);
      if (pair.latestVersion === plan.version) assert.equal(pair.latestDigest, expected);
      return pair.latestDigest;
    };
    await advance(service, id, "oss/stable-pair", expected, observe, (g) =>
      service.commitStablePair(id, g.id, bytes.toString("base64")),
    );
  }
}

export async function promoteGithub(
  service,
  id,
  plan,
  dir,
  repo,
  runGh = (...args) => execFileSync("gh", args),
) {
  if (plan.mode !== "channel") return;
  const tag = "channel-sync-release",
    name = "sync-release.json";
  const bytes = readFileSync(join(dir, "native", name));
  const digest = sha(bytes);
  assert.equal(digest, plan.files["native/" + name]);
  const gh = (...args) =>
    runGh(...args)
      .toString()
      .trim();
  const query = () =>
    JSON.parse(gh("release", "view", tag, "--repo", repo, "--json", "isPrerelease,assets,tagName"));
  // An absent prerelease is bootstrapped by a create-only operation. Distinguish
  // absence explicitly from insufficient permission or a failed transport.
  const listed = JSON.parse(
    gh("api", "--paginate", "--slurp", "repos/" + repo + "/releases?per_page=100"),
  ).flat();
  if (!listed.some((r) => r.tag_name === tag)) {
    try {
      gh(
        "release",
        "create",
        tag,
        "--repo",
        repo,
        "--target",
        id.source,
        "--prerelease",
        "--title",
        "channel: sync-release",
        "--notes",
        "Rolling channel manifest",
      );
    } catch (error) {
      if (!query().isPrerelease) throw error;
    }
  }
  const releaseId = () => JSON.parse(gh("api", "repos/" + repo + "/releases/tags/" + tag)).id;
  const asset = (label) => {
    const r = query();
    assert.equal(r.tagName, tag);
    assert.equal(r.isPrerelease, true);
    const list = r.assets.filter((a) => a.name === label);
    assert.ok(list.length <= 1);
    if (!list.length) return null;
    assert.match(list[0].digest, /^sha256:[a-f0-9]{64}$/);
    return list[0];
  };
  const rename = (old, label) =>
    gh(
      "api",
      "--method",
      "PATCH",
      "repos/" + repo + "/releases/assets/" + old.apiId,
      "-f",
      "name=" + label,
    );
  const info = (label) => {
    const a = asset(label);
    if (!a) return null;
    // gh release view exposes GraphQL IDs. Resolve the numeric REST asset ID.
    const pages = JSON.parse(
      gh(
        "api",
        "--paginate",
        "--slurp",
        "repos/" + repo + "/releases/" + releaseId() + "/assets?per_page=100",
      ),
    ).flat();
    const rest = pages.find((x) => x.name === label);
    assert.equal(rest?.digest, a.digest);
    return { ...a, apiId: rest.id };
  };
  const staged = "sync-release-" + digest + ".json";
  if (asset(name)?.digest === "sha256:" + digest)
    return advance(
      service,
      id,
      "github/canonical",
      digest,
      async () => asset(name)?.digest.slice(7) ?? null,
      () => {
        throw Error("Canonical changed during verification");
      },
    );
  // Upload using the API so the local fixture filename need not equal its
  // immutable staging name. The repository and release ID are explicit.
  await advance(
    service,
    id,
    "github/stage/" + digest,
    digest,
    async () => asset(staged)?.digest.slice(7) ?? null,
    () => {
      const url =
        "https://uploads.github.com/repos/" +
        repo +
        "/releases/" +
        releaseId() +
        "/assets?name=" +
        staged;
      gh(
        "api",
        url,
        "--method",
        "POST",
        "-H",
        "Content-Type: application/json",
        "--input",
        join(dir, "native", name),
      );
    },
  );
  const old = info(name);
  if (old && old.digest !== "sha256:" + digest) {
    const raw = runGh(
      "api",
      "repos/" + repo + "/releases/assets/" + old.apiId,
      "-H",
      "Accept: application/octet-stream",
    );
    assert.equal(sha(raw), old.digest.slice(7));
    const previousVersion = JSON.parse(raw).version;
    assert.notEqual(
      previousVersion,
      plan.version,
      "Different rolling bytes for the same channel version",
    );
    compareVersion("channel", previousVersion, plan.version);
    const backup = "prior-" + old.digest.slice(7) + ".json";
    await advance(
      service,
      id,
      "github/retain/" + old.digest,
      old.digest,
      async () => asset(backup)?.digest ?? null,
      () => rename(old, backup),
    );
  }
  await advance(
    service,
    id,
    "github/canonical",
    digest,
    async () => asset(name)?.digest.slice(7) ?? null,
    () => {
      assert.equal(asset(name), null);
      const candidate = info(staged);
      assert.equal(candidate.digest, "sha256:" + digest);
      rename(candidate, name);
    },
  );
}
