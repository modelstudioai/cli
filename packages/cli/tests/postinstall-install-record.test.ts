import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
import pkg from "../package.json" with { type: "json" };
import { recordNpmInstall } from "../postinstall.js";

const postinstallPath = fileURLToPath(new URL("../postinstall.js", import.meta.url));

function withInstallEnv(run: (configDir: string) => void): void {
  const savedConfigDir = process.env.BAILIAN_CONFIG_DIR;
  const savedGlobal = process.env.npm_config_global;
  const savedDoNotTrack = process.env.DO_NOT_TRACK;
  const configDir = mkdtempSync(join(tmpdir(), "bl-postinstall-record-"));
  process.env.BAILIAN_CONFIG_DIR = configDir;
  process.env.npm_config_global = "true";
  delete process.env.DO_NOT_TRACK;
  try {
    run(configDir);
  } finally {
    if (savedConfigDir === undefined) delete process.env.BAILIAN_CONFIG_DIR;
    else process.env.BAILIAN_CONFIG_DIR = savedConfigDir;
    if (savedGlobal === undefined) delete process.env.npm_config_global;
    else process.env.npm_config_global = savedGlobal;
    if (savedDoNotTrack === undefined) delete process.env.DO_NOT_TRACK;
    else process.env.DO_NOT_TRACK = savedDoNotTrack;
    chmodSync(configDir, 0o700);
    rmSync(configDir, { recursive: true, force: true });
  }
}

test("global install writes a fresh npm record once", () => {
  withInstallEnv((configDir) => {
    const savedLifecycle = process.env.npm_lifecycle_event;
    process.env.npm_lifecycle_event = "postinstall";
    let launches = 0;
    const launchFirstInstallReport = () => {
      launches += 1;
    };
    let reachLaunches = 0;
    const launchCapabilityReach = () => {
      reachLaunches += 1;
    };
    try {
      recordNpmInstall({ launchFirstInstallReport, launchCapabilityReach });
      const recordPath = join(configDir, "install.json");
      const record = JSON.parse(readFileSync(recordPath, "utf8")) as {
        install_channel: string;
        first_version: string;
        first_installed_at: string;
        observed_at: string;
      };
      expect(record).toMatchObject({
        version: 1,
        install_channel: "npm",
        first_version: pkg.version,
      });
      expect(record).not.toHaveProperty("anchor");
      expect(record.first_installed_at).toBe(record.observed_at);
      expect(statSync(recordPath).mode & 0o777).toBe(0o600);
      expect(launches).toBe(1);
      // First-install reach fires at install time; a second install fires again, because the first attempt
      // may never have started bl. Dedup is the CLI's T1 marker, so the installer must not suppress it.
      expect(reachLaunches).toBe(1);

      record.first_installed_at = "2020-01-02T03:04:05.000Z";
      record.observed_at = "2020-01-02T03:04:05.000Z";
      writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
      recordNpmInstall({ launchFirstInstallReport, launchCapabilityReach });
      const again = JSON.parse(readFileSync(recordPath, "utf8")) as { first_installed_at: string };
      expect(again.first_installed_at).toBe("2020-01-02T03:04:05.000Z");
      expect(launches).toBe(1);
      // The record is never rewritten, but the reach attempt may retry; repeat fires dedup silently in the CLI.
      expect(reachLaunches).toBe(2);
    } finally {
      if (savedLifecycle === undefined) delete process.env.npm_lifecycle_event;
      else process.env.npm_lifecycle_event = savedLifecycle;
    }
  });
});

test("an existing config directory is not counted as a new install", () => {
  withInstallEnv((configDir) => {
    const savedLifecycle = process.env.npm_lifecycle_event;
    process.env.npm_lifecycle_event = "postinstall";
    let launches = 0;
    let reachLaunches = 0;
    try {
      writeFileSync(join(configDir, "install-method"), "binary\n");
      recordNpmInstall({
        launchFirstInstallReport: () => {
          launches += 1;
        },
        launchCapabilityReach: () => {
          reachLaunches += 1;
        },
      });
      const record = JSON.parse(readFileSync(join(configDir, "install.json"), "utf8")) as Record<
        string,
        unknown
      >;
      expect(record.install_channel).toBe("npm");
      expect(record).not.toHaveProperty("anchor");
      expect(record).not.toHaveProperty("first_installed_at");
      expect(launches).toBe(0);
      // Reinstall over another channel on an existing machine: not a new install, so T1 must not fire.
      expect(reachLaunches).toBe(0);
    } finally {
      if (savedLifecycle === undefined) delete process.env.npm_lifecycle_event;
      else process.env.npm_lifecycle_event = savedLifecycle;
    }
  });
});

test("a failed reach attempt stays retryable on the next install", () => {
  withInstallEnv((configDir) => {
    const savedLifecycle = process.env.npm_lifecycle_event;
    process.env.npm_lifecycle_event = "postinstall";
    let reachLaunches = 0;
    const launchCapabilityReach = () => {
      reachLaunches += 1;
    };
    try {
      // First install: bl never started (equivalent to a failed spawn), so nothing was recorded.
      recordNpmInstall({ launchFirstInstallReport: () => {}, launchCapabilityReach });
      expect(reachLaunches).toBe(1);
      // Second install: the install.json / wiki state this very install wrote must not lock the user out forever.
      recordNpmInstall({ launchFirstInstallReport: () => {}, launchCapabilityReach });
      expect(reachLaunches).toBe(2);
      // Once the machine really was used before (state files older than this install exist), stop firing.
      writeFileSync(join(configDir, "config.json"), "{}\n");
      recordNpmInstall({ launchFirstInstallReport: () => {}, launchCapabilityReach });
      expect(reachLaunches).toBe(2);
    } finally {
      if (savedLifecycle === undefined) delete process.env.npm_lifecycle_event;
      else process.env.npm_lifecycle_event = savedLifecycle;
    }
  });
});

test("non-global install, opt-out, and a broken file do not create or repair a record", () => {
  withInstallEnv((configDir) => {
    const launchCapabilityReach = () => {};
    process.env.npm_config_global = "false";
    recordNpmInstall({ launchCapabilityReach });
    expect(() => statSync(join(configDir, "install.json"))).toThrow();

    process.env.npm_config_global = "true";
    process.env.DO_NOT_TRACK = "1";
    recordNpmInstall({ launchCapabilityReach });
    expect(() => statSync(join(configDir, "install.json"))).toThrow();

    delete process.env.DO_NOT_TRACK;
    writeFileSync(join(configDir, "install.json"), "{");
    recordNpmInstall({ launchCapabilityReach });
    expect(readFileSync(join(configDir, "install.json"), "utf8")).toBe("{");
  });
});

test("telemetry opt-out does not suppress the first-install reach attempt", () => {
  withInstallEnv((configDir) => {
    const savedLifecycle = process.env.npm_lifecycle_event;
    process.env.npm_lifecycle_event = "postinstall";
    process.env.DO_NOT_TRACK = "1";
    let reachLaunches = 0;
    try {
      recordNpmInstall({
        launchFirstInstallReport: () => {
          throw new Error("first_install must not be reported under DO_NOT_TRACK");
        },
        launchCapabilityReach: () => {
          reachLaunches += 1;
        },
      });
      expect(() => statSync(join(configDir, "install.json"))).toThrow();
      // Reach is product behavior, not telemetry: opting out of telemetry turns off reporting only, never the suggestion itself.
      expect(reachLaunches).toBe(1);
    } finally {
      if (savedLifecycle === undefined) delete process.env.npm_lifecycle_event;
      else process.env.npm_lifecycle_event = savedLifecycle;
    }
  });
});

test("an unwritable config directory does not throw", () => {
  if (typeof process.getuid === "function" && process.getuid() === 0) return;
  withInstallEnv((configDir) => {
    chmodSync(configDir, 0o500);
    expect(() => recordNpmInstall({ launchCapabilityReach: () => {} })).not.toThrow();
    expect(() => statSync(join(configDir, "install.json"))).toThrow();
  });
});

test("wiki download failure still leaves the install record and exits 0", () => {
  const root = mkdtempSync(join(tmpdir(), "bl-postinstall-spawn-"));
  const configDir = join(root, "config");
  mkdirSync(configDir);
  const preloadPath = join(root, "offline.mjs");
  writeFileSync(preloadPath, "globalThis.fetch = async () => { throw new Error('offline'); };\n");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    npm_config_global: "true",
    BAILIAN_CONFIG_DIR: configDir,
  };
  delete env.DO_NOT_TRACK;

  try {
    const result = spawnSync(process.execPath, ["--import", preloadPath, postinstallPath], {
      env,
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("wiki data pre-download skipped");
    const record = JSON.parse(readFileSync(join(configDir, "install.json"), "utf8")) as {
      install_channel: string;
      first_installed_at: string;
    };
    expect(record).not.toHaveProperty("origin");
    expect(record.install_channel).toBe("npm");
    expect(record.first_installed_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
