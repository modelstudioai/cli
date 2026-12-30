import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { validateSkillVersion } from "../release-automation.mjs";

const indexUrl = "https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/skills/index.json";

// FC names each object by hashing relative paths and uncompressed file bytes.
// Read the approved Git objects, never the build's mutable working directory.
export function skillObjects(source, version, cwd = process.cwd()) {
  assert.match(source, /^[a-f0-9]{40}$/);
  const entries = execFileSync("git", ["ls-tree", "-rz", source, "skills/"], {
    cwd,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [header, ...path] = entry.split("\t");
      const [mode, , oid] = header.split(" ");
      const [, name, ...parts] = path.join("\t").split("/");
      return { name, path: parts.join("/"), mode, oid };
    });
  const hashes = new Map(
    entries
      .filter((entry) => entry.path === "SKILL.md" && entry.name.startsWith("bailian-"))
      .map((entry) => [entry.name, createHash("sha256")]),
  );
  assert.ok(hashes.size, "Missing official Skills in release source");
  const files = entries
    .filter((entry) => hashes.has(entry.name))
    .sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  const blobs = execFileSync("git", ["cat-file", "--batch"], {
    cwd,
    input: files.map((file) => file.oid + "\n").join(""),
    maxBuffer: 64 * 1024 * 1024,
  });
  let offset = 0;
  for (const file of files) {
    assert.match(file.mode, /^100(644|755)$/, "Skill must contain regular files");
    const start = blobs.indexOf(10, offset) + 1;
    const [oid, type, size] = blobs.toString("ascii", offset, start - 1).split(" ");
    assert.equal(oid, file.oid);
    assert.equal(type, "blob");
    const end = start + Number(size);
    assert.equal(blobs[end], 10);
    const bytes = blobs.subarray(start, end);
    if (file.path === "SKILL.md") {
      const manifest = bytes.toString("utf8");
      validateSkillVersion(manifest, manifest, version);
    }
    hashes.get(file.name).update(file.path).update(bytes);
    offset = end + 1;
  }
  return Object.fromEntries(
    [...hashes].map(([name, hash]) => [name, "sha256-" + hash.digest("hex") + ".tar.br"]),
  );
}

// requireRecovery already proved ancestry. A later business merge can replace
// an object in the rolling index. Never write over it or accept a mixed snapshot.
export function skillScope({ source, tip, target, original, current }) {
  assert.deepEqual(
    Object.keys(current).sort(),
    Object.keys(original).sort(),
    "Official Skill set changed",
  );
  const changed = Object.keys(original).filter((name) => current[name] !== original[name]);
  if (changed.length) {
    assert.equal(target, "sync-skills", "main Skills changed. Inspect and use PR:sync-skills");
    console.log("Checking superseding main snapshot", tip, changed);
    return { expected: current, skillsSource: tip, readOnly: true };
  }
  return { expected: original, skillsSource: source, readOnly: target === "confirm-cdn" };
}

export async function syncReleaseSkills({
  expected,
  canSync,
  readOnly = false,
  trigger = process.env.FC_TRIGGER_URL,
  request = fetch,
  sleep = setTimeout,
}) {
  const names = Object.keys(expected);
  assert.ok(names.length);
  async function mismatches() {
    const response = await request(indexUrl, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(response.status, 200, "Skill index HTTP " + response.status);
    const { skills } = await response.json();
    assert.ok(
      skills && typeof skills === "object" && !Array.isArray(skills),
      "Invalid Skill index",
    );
    return names.filter((name) => {
      const object = expected[name];
      const hash = object.replace(/^sha256-(.+)\.tar\.br$/, "sha256:$1");
      return skills[name]?.object !== object || skills[name]?.contentHash !== hash;
    });
  }

  // A previous request may already have succeeded. Only poke FC after a valid read.
  async function readIndex(delays) {
    for (const delay of delays) {
      try {
        return await mismatches();
      } catch (error) {
        console.warn("Skill index read failed:", error.message);
        await sleep(delay);
      }
    }
    return mismatches();
  }
  let missing = await readIndex([1000, 2000]);
  if (missing.length) {
    assert.ok(
      !readOnly,
      "Skill index differs: " + missing.join(", ") + ". Check main sync before PR:sync-skills",
    );
    assert.ok(trigger?.trim(), "Missing FC_TRIGGER_URL");
    const url =
      trigger.trim().replace(/\/+$/, "") + "/publish-skills?repo=modelstudioai/cli&branch=main";
    assert.ok(canSync(), "main Skills changed since release. Reconcile before retrying");
    console.log("Requesting main Skill sync for", missing);
    let result;
    try {
      const response = await request(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(60000),
      });
      result = "HTTP " + response.status;
      await response.body?.cancel();
    } catch {
      result = "no response";
    }
    console.log("FC publish-skills:", result);
    // Acknowledgement is not publication evidence. Never resend in the polling loop.
    for (const wait of [0, 1000, 2000, 4000, 8000, 15000]) {
      if (wait) await sleep(wait);
      try {
        missing = await mismatches();
        if (!missing.length) break;
      } catch (error) {
        console.warn("Skill index read failed:", error.message);
      }
    }
    if (missing.length)
      throw new Error(
        "Skill sync (" +
          result +
          ") unverified: " +
          missing.join(", ") +
          ". Retry with PR:sync-skills",
      );
  }
  console.log("Verified " + names.length + " official Skill objects in OSS index");
}
