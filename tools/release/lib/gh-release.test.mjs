import { beforeEach, expect, test, vi } from "vite-plus/test";
import { tryRun } from "./proc.mjs";
import { getRelease } from "./gh-release.mjs";

vi.mock("./proc.mjs", () => ({ run: vi.fn(), runCapture: vi.fn(), tryRun: vi.fn() }));

const repo = "modelstudioai/cli";
const tag = "v0.0.0-beta-1234567-202612151425";
const success = (stdout) => ({ status: 0, stdout, stderr: "" });
const missing = { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };

beforeEach(() => vi.mocked(tryRun).mockReset());

test("loads an untagged draft and its artifact integrity by database ID", () => {
  vi.mocked(tryRun)
    .mockReturnValueOnce(missing)
    .mockReturnValueOnce(success("4825\n"))
    .mockReturnValueOnce(
      success(
        JSON.stringify({
          id: 4825,
          tag_name: tag,
          draft: true,
          prerelease: true,
          assets: [{ name: "SHA256SUMS", size: 90, digest: "sha256:fixture" }],
        }),
      ),
    );

  expect(getRelease(tag, repo)).toEqual({
    id: 4825,
    draft: true,
    prerelease: true,
    publishedAt: null,
    assets: [{ name: "SHA256SUMS", size: 90, digest: "sha256:fixture" }],
  });
  expect(tryRun).toHaveBeenLastCalledWith("gh", ["api", `repos/${repo}/releases/4825`]);
});

test("returns null only when both lookups report a missing release", () => {
  vi.mocked(tryRun)
    .mockReturnValueOnce(missing)
    .mockReturnValueOnce({ ...missing, stderr: "release not found\n" });
  expect(getRelease(tag, repo)).toBeNull();
});

test("surfaces a draft lookup transport failure", () => {
  vi.mocked(tryRun)
    .mockReturnValueOnce(missing)
    .mockReturnValueOnce({ ...missing, stderr: "connection reset" });
  expect(() => getRelease(tag, repo)).toThrow("connection reset");
});

test.each(["stable", "channel"])(
  "validates and publishes the same %s release by ID",
  async (mode) => {
    const { verifyVersionRelease } = await import("./gh-release.mjs");
    const { matrixAssetNames } = await import("./binary-build.mjs");
    const prerelease = mode === "channel";
    const version = prerelease ? "2.28.0-beta.476" : "2.28.0";
    const source = "a".repeat(40);
    const assets = [...matrixAssetNames(version), "SHA256SUMS"].map((name) => ({
      name,
      state: "uploaded",
      digest: "sha256:" + "b".repeat(64),
    }));
    const plan = {
      version,
      mode,
      source,
      tag: "v" + version,
      files: Object.fromEntries(
        assets.map((asset) => ["native/" + asset.name, asset.digest.slice(7)]),
      ),
    };
    const release = {
      id: 42,
      tag_name: plan.tag,
      target_commitish: source,
      draft: true,
      prerelease,
      assets,
    };
    const calls = [];
    const refs = [];
    const gh = (command, path, ...args) => {
      if (command === "release") return { databaseId: 42 };
      if (path.endsWith("/git/matching-refs/tags/" + plan.tag)) return refs;
      if (path.includes("/git/ref/")) {
        if (prerelease && release.draft) throw Error("tag not created yet");
        return { object: { type: "commit", sha: source } };
      }
      expect(path).toBe("repos/" + repo + "/releases/42");
      calls.push(args);
      if (args.length) {
        expect(args).toEqual(["--method", "PATCH", "-F", "draft=false"]);
        release.draft = false;
      }
      return structuredClone(release);
    };
    const check = (options = {}) => verifyVersionRelease(plan, repo, { gh, ...options });
    expect(check({ requireDraft: true })).toBe(42);
    expect(() => check({ expectedId: 43, publish: true })).toThrow();
    const good = assets[0].digest;
    assets[0].digest = "sha256:" + "c".repeat(64);
    expect(() => check({ publish: true })).toThrow();
    assets[0].digest = good;
    if (prerelease) {
      release.target_commitish = "b".repeat(40);
      expect(() => check({ publish: true })).toThrow();
      release.target_commitish = source;
      const wrong = { type: "commit", sha: "c".repeat(40) };
      refs.push({ ref: "refs/tags/" + plan.tag + "0", object: wrong });
      expect(check({ requireDraft: true })).toBe(42);
      refs.push({ ref: "refs/tags/" + plan.tag, object: wrong });
      expect(() => check({ requireDraft: true })).toThrow();
      expect(() => check({ publish: true })).toThrow();
      refs[1].object = { type: "commit", sha: source };
      expect(check({ requireDraft: true })).toBe(42);
    }
    expect(calls.every((args) => !args.length)).toBe(true);
    check({ expectedId: 42, publish: true });
    expect(calls.at(-1)).toEqual([]);
    check({ expectedId: 42, publish: true });
    expect(calls.filter((args) => args.length)).toHaveLength(1);
  },
);
