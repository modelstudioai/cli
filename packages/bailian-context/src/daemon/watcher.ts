import { existsSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";

export interface LocalWatcherHandle {
  close(): void;
}

export function startLocalMarkdownWatcher(
  homeDir: string,
  onChange: () => void,
  debounceMs = 200,
): LocalWatcherHandle {
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (filename?: string | Buffer | null) => {
    const name = filename ? String(filename).replace(/\\/g, "/") : "";
    if (
      name.startsWith("cache/") ||
      name.endsWith(".tmp") ||
      name === "daemon.pid" ||
      name === "state.json"
    ) {
      return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      onChange();
    }, debounceMs);
  };

  const watchTargets = [
    homeDir,
    join(homeDir, "digest"),
    join(homeDir, "digest", "personal"),
    join(homeDir, "digest", "procedure"),
    join(homeDir, "digest", "wiki"),
    join(homeDir, "skills"),
    join(homeDir, "daily"),
  ];

  // Try recursive watch on homeDir first (supported on macOS/Windows/Node 22 Linux)
  try {
    const rootWatcher = watch(homeDir, { recursive: true }, (_event, filename) => {
      schedule(filename);
    });
    rootWatcher.on("error", () => {});
    watchers.push(rootWatcher);
  } catch {
    for (const dir of watchTargets) {
      if (!existsSync(dir)) continue;
      try {
        const w = watch(dir, (_event, filename) => schedule(filename));
        w.on("error", () => {});
        watchers.push(w);
      } catch {
        // ignore unsupported directory watcher
      }
    }
  }

  return {
    close() {
      if (timer) clearTimeout(timer);
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
    },
  };
}
