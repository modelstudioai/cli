import assert from "node:assert/strict";
import { ALL_PACKAGES } from "./packages.mjs";
import { matrixAssetNames } from "./binary-build.mjs";

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function newer(a, b) {
  const x = a.split(".").map(BigInt),
    y = b.split(".").map(BigInt);
  const i = x.findIndex((n, j) => n !== y[j]);
  return i !== -1 && x[i] > y[i];
}

async function readPublic(url) {
  const response = await fetch(url, {
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(response.status, 200, "Cannot verify stable publication at " + url);
  return response.json();
}

// All remote reads are of repository metadata or fixed public release destinations.
export async function publishedStable(api, main, read = readPublic) {
  const release = await api.get("/releases/latest");
  const version = release.tag_name?.replace(/^v/, "");
  assert.ok(
    stable.test(version) &&
      release.tag_name === "v" + version &&
      release.draft === false &&
      release.prerelease === false &&
      release.published_at,
    "Missing official stable GitHub release",
  );
  for (const name of [...matrixAssetNames(version), "SHA256SUMS"])
    assert.ok(
      release.assets.some((a) => a.name === name && a.state === "uploaded" && a.size > 0),
      "Missing stable release asset: " + name,
    );
  // A draft release can reserve a version before its Git ref exists.
  for (const other of await api.list("/releases")) {
    const v = other.tag_name?.slice(1);
    assert.ok(
      !(other.tag_name === "v" + v && stable.test(v) && newer(v, version)),
      "Newer GitHub release version already occupied: " + other.tag_name,
    );
  }
  const tags = await api.list("/tags");
  const sha = tags.find((t) => t.name === release.tag_name)?.commit?.sha;
  assert.match(sha ?? "", /^[a-f0-9]{40}$/);
  for (const tag of tags) {
    const v = tag.name.replace(/^(v|release-ownership\/)/, "");
    assert.ok(
      !(v !== tag.name && stable.test(v) && newer(v, version)),
      "Newer stable version tagged or claimed: " + tag.name,
    );
  }
  const relation = await api.get("/compare/" + sha + "..." + main);
  assert.ok(
    ["ahead", "identical"].includes(relation.status) && relation.merge_base_commit?.sha === sha,
    "Published commit is not an ancestor of pinned main",
  );
  await Promise.all(
    ALL_PACKAGES.map(async (pkg) => {
      const data = await read("https://registry.npmjs.org/" + pkg.name);
      assert.ok(
        data.name === pkg.name &&
          data["dist-tags"]?.latest === version &&
          data.versions?.[version]?.version === version,
        "Stable npm publication disagrees: " + pkg.name,
      );
      assert.ok(
        !Object.keys(data.versions).some((v) => stable.test(v) && newer(v, version)),
        "Newer stable npm version already occupied: " + pkg.name,
      );
    }),
  );
  for (const file of ["manifest.json", "latest.json"]) {
    const pointer = await read("https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/release/" + file);
    assert.equal(pointer.version, version, "Stable OSS pointer disagrees: " + file);
  }
  return { version, sha };
}
