import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { mirrorReleaseAssetsToOss } from "./oss-direct-upload.mjs";

describe("OSS upload via FC", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("refreshes the GitHub OIDC token before release-finalize", async () => {
    const tempDirectory = await mkdtemp(join(tmpdir(), "bailian-oss-upload-"));
    const assetPath = join(tempDirectory, "asset.bin");
    await writeFile(assetPath, "asset");

    vi.stubEnv("FC_TRIGGER_URL", "https://fc.example");
    vi.stubEnv("FC_RELEASE_AUDIENCE", "release-test");
    vi.stubEnv("ACTIONS_ID_TOKEN_REQUEST_TOKEN", "request-token");
    vi.stubEnv("ACTIONS_ID_TOKEN_REQUEST_URL", "https://oidc.example/token");

    let oidcRequestCount = 0;
    const fcAuthorizations = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init = {}) => {
        const url = String(input);
        if (url.startsWith("https://oidc.example/token")) {
          oidcRequestCount += 1;
          return Response.json({ value: `oidc-token-${oidcRequestCount}` });
        }
        if (url === "https://fc.example/release-prepare") {
          fcAuthorizations.push(init.headers.Authorization);
          return Response.json({
            success: true,
            uploads: [
              {
                key: "release/test/asset.bin",
                putUrl: "http://oss.example/asset.bin?signature=a%2Fb%2Bc&x=http://original",
                contentType: "application/octet-stream",
              },
            ],
          });
        }
        if (url === "https://oss.example/asset.bin?signature=a%2Fb%2Bc&x=http://original") {
          return new Response(null, { status: 200 });
        }
        if (url === "https://fc.example/release-finalize") {
          fcAuthorizations.push(init.headers.Authorization);
          if (init.headers.Authorization !== "Bearer oidc-token-2") {
            return Response.json(
              { success: false, error: "OIDC token 已过期", status: 403 },
              { status: 403 },
            );
          }
          return Response.json({ success: true });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(
        mirrorReleaseAssetsToOss({ plans: [{ tag: "test", paths: [assetPath] }] }),
      ).resolves.toEqual({ uploaded: 1, skipped: false });
      expect(oidcRequestCount).toBe(2);
      expect(fcAuthorizations).toEqual(["Bearer oidc-token-1", "Bearer oidc-token-2"]);
    } finally {
      await rm(tempDirectory, { recursive: true, force: true });
    }
  });

  it("re-signs expired presigned URLs and resumes only the remaining files", async () => {
    const tempDirectory = await mkdtemp(join(tmpdir(), "bailian-oss-resign-"));
    const firstPath = join(tempDirectory, "first.bin");
    const secondPath = join(tempDirectory, "second.bin");
    await writeFile(firstPath, "first");
    await writeFile(secondPath, "second");

    vi.stubEnv("FC_TRIGGER_URL", "https://fc.example");
    vi.stubEnv("FC_RELEASE_AUDIENCE", "release-test");
    vi.stubEnv("ACTIONS_ID_TOKEN_REQUEST_TOKEN", "request-token");
    vi.stubEnv("ACTIONS_ID_TOKEN_REQUEST_URL", "https://oidc.example/token");

    const prepareCalls = [];
    let secondPutCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init = {}) => {
        const url = String(input);
        if (url.startsWith("https://oidc.example/token")) {
          return Response.json({ value: "oidc-token" });
        }
        if (url === "https://fc.example/release-prepare") {
          const payload = JSON.parse(init.body);
          prepareCalls.push(payload.files.map((file) => file.name));
          return Response.json({
            success: true,
            uploads: payload.files.map((file) => ({
              key: `release/test/${file.name}`,
              putUrl: `http://oss.example/${file.name}?round=${prepareCalls.length}`,
              contentType: "application/octet-stream",
            })),
          });
        }
        if (url === "https://fc.example/release-finalize") {
          return Response.json({ success: true });
        }
        if (url.startsWith("https://oss.example/first.bin")) {
          return new Response(null, { status: 200 });
        }
        if (url.startsWith("https://oss.example/second.bin")) {
          secondPutCount += 1;
          if (secondPutCount === 1) {
            return new Response(
              "<Error><Code>AccessDenied</Code><Message>Request has expired.</Message></Error>",
              { status: 403 },
            );
          }
          return new Response(null, { status: 200 });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(
        mirrorReleaseAssetsToOss({ plans: [{ tag: "test", paths: [firstPath, secondPath] }] }),
      ).resolves.toEqual({ uploaded: 2, skipped: false });
      expect(prepareCalls).toEqual([["first.bin", "second.bin"], ["second.bin"]]);
      expect(secondPutCount).toBe(2);
    } finally {
      await rm(tempDirectory, { recursive: true, force: true });
    }
  });

  it("gives up after bounded presign refresh rounds when URLs keep expiring", async () => {
    const tempDirectory = await mkdtemp(join(tmpdir(), "bailian-oss-expire-"));
    const assetPath = join(tempDirectory, "asset.bin");
    await writeFile(assetPath, "asset");

    vi.stubEnv("FC_TRIGGER_URL", "https://fc.example");
    vi.stubEnv("FC_RELEASE_AUDIENCE", "release-test");
    vi.stubEnv("ACTIONS_ID_TOKEN_REQUEST_TOKEN", "request-token");
    vi.stubEnv("ACTIONS_ID_TOKEN_REQUEST_URL", "https://oidc.example/token");

    let prepareCount = 0;
    let putCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input) => {
        const url = String(input);
        if (url.startsWith("https://oidc.example/token")) {
          return Response.json({ value: "oidc-token" });
        }
        if (url === "https://fc.example/release-prepare") {
          prepareCount += 1;
          return Response.json({
            success: true,
            uploads: [
              {
                key: "release/test/asset.bin",
                putUrl: `https://oss.example/asset.bin?round=${prepareCount}`,
                contentType: "application/octet-stream",
              },
            ],
          });
        }
        if (url.startsWith("https://oss.example/asset.bin")) {
          putCount += 1;
          return new Response(
            "<Error><Code>AccessDenied</Code><Message>Request has expired.</Message></Error>",
            { status: 403 },
          );
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(
        mirrorReleaseAssetsToOss({ plans: [{ tag: "test", paths: [assetPath] }] }),
      ).rejects.toThrow(/kept expiring after 3 rounds/);
      expect(prepareCount).toBe(3);
      expect(putCount).toBe(3);
    } finally {
      await rm(tempDirectory, { recursive: true, force: true });
    }
  });

  it("fails fast on non-expired upload errors without re-signing", async () => {
    const tempDirectory = await mkdtemp(join(tmpdir(), "bailian-oss-hardfail-"));
    const assetPath = join(tempDirectory, "asset.bin");
    await writeFile(assetPath, "asset");

    vi.stubEnv("FC_TRIGGER_URL", "https://fc.example");
    vi.stubEnv("FC_RELEASE_AUDIENCE", "release-test");
    vi.stubEnv("ACTIONS_ID_TOKEN_REQUEST_TOKEN", "request-token");
    vi.stubEnv("ACTIONS_ID_TOKEN_REQUEST_URL", "https://oidc.example/token");

    let prepareCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input) => {
        const url = String(input);
        if (url.startsWith("https://oidc.example/token")) {
          return Response.json({ value: "oidc-token" });
        }
        if (url === "https://fc.example/release-prepare") {
          prepareCount += 1;
          return Response.json({
            success: true,
            uploads: [
              {
                key: "release/test/asset.bin",
                putUrl: "https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/release/test/asset.bin",
                contentType: "application/octet-stream",
              },
            ],
          });
        }
        if (
          url.startsWith("https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/release/test/asset.bin")
        ) {
          return new Response("boom", { status: 500 });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(
        mirrorReleaseAssetsToOss({
          plans: [{ tag: "test", paths: [assetPath] }],
          maxRetries: 0,
        }),
      ).rejects.toThrow(/OSS upload failed for release\/test\/asset\.bin/);
      expect(prepareCount).toBe(1);
    } finally {
      await rm(tempDirectory, { recursive: true, force: true });
    }
  });
});
