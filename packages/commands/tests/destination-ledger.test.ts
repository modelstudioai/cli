import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { LocalizedText, Settings } from "bailian-cli-core";
import {
  clipUtf8Bytes,
  createDestinationLedger,
  ledgerDestIdentity,
  preflightDeliveryDirectory,
  preflightDestPaths,
} from "../src/commands/shared/delivery.ts";
import { decodeStrictBase64 } from "../src/commands/shared/strict-base64.ts";

const localize = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);
let directory = "";

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "bl-ledger-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

test("directory and explicit path preflights accumulate in one ledger", () => {
  const outDir = join(directory, "out");
  mkdirSync(outDir);
  const first = join(outDir, "first.png");
  const second = join(outDir, "second.png");
  const ledger = createDestinationLedger();
  const settings = {} as Settings;

  expect(preflightDeliveryDirectory(settings, { outDir, subDir: "images", localize, ledger })).toBe(
    ledger,
  );
  expect(preflightDestPaths([first, second], { force: true, localize, ledger })).toBe(ledger);

  expect(ledger.directories).toHaveLength(1);
  expect(ledgerDestIdentity(ledger, first)?.existed).toBe(false);
  expect(ledgerDestIdentity(ledger, second)?.existed).toBe(false);
  expect(ledger.files.has(realpathSync.native(outDir) + "/.bailian-write-check")).toBe(false);

  const auto = join(outDir, "auto.png");
  const derived = ledgerDestIdentity(ledger, auto);
  expect(derived?.existed).toBe(false);
  expect(derived?.ancestor?.ino).toBe(ledger.directories[0]?.ancestor.ino);
});

test("a repeated preflight keeps the first recorded identity", () => {
  const dest = join(directory, "same.png");
  const ledger = createDestinationLedger();
  preflightDestPaths([dest], { force: true, localize, ledger });
  writeFileSync(dest, "later");
  preflightDestPaths([dest], { force: true, localize, ledger });
  expect(ledgerDestIdentity(ledger, dest)?.existed).toBe(false);
});

test("an auto-named destination keeps the recorded ancestor after the directory is replaced", () => {
  const outDir = join(directory, "out");
  mkdirSync(outDir);
  const ledger = createDestinationLedger();
  preflightDeliveryDirectory({} as Settings, { outDir, subDir: "images", localize, ledger });
  renameSync(outDir, join(directory, "moved"));
  mkdirSync(outDir);
  expect(() => ledgerDestIdentity(ledger, join(outDir, "auto.png"))).toThrow(
    /changed during transfer/,
  );
});

test("clipUtf8Bytes truncates on code point boundaries", () => {
  expect(clipUtf8Bytes("abcdef", 3)).toBe("abc");
  expect(clipUtf8Bytes("你好世界", 7)).toBe("你好");
  expect(clipUtf8Bytes("a😀b", 4)).toBe("a");
  expect(clipUtf8Bytes("a😀b", 5)).toBe("a😀");
  expect(Buffer.byteLength(clipUtf8Bytes("😀".repeat(40), 11))).toBeLessThanOrEqual(11);
  expect(clipUtf8Bytes("abc", 0)).toBe("");
});

test("decodeStrictBase64 accepts standard padded base64 and rejects damaged frames", () => {
  expect([...decodeStrictBase64("AQID")]).toEqual([1, 2, 3]);
  expect([...decodeStrictBase64("AQ==")]).toEqual([1]);
  expect([...decodeStrictBase64("AQI=")]).toEqual([1, 2]);
  expect(decodeStrictBase64("").length).toBe(0);
  for (const damaged of ["AQ!D", "AQ=", "AQ===", "A===", "AQID\n", "AQ-_", "AB=="]) {
    expect(() => decodeStrictBase64(damaged), damaged).toThrow(/Invalid base64/);
  }
});
