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
