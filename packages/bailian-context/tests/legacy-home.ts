import { ConfigSchema } from "../src/shared/index.ts";
import { StateStore } from "../src/store/state-store.ts";

// Keep tests of the pre-V3 adapters and plugin contract on an actual pre-V3 profile.
export function legacyHome(home: string) {
  const store = new StateStore(home);
  store.ensureInitialized();
  store.saveConfig(ConfigSchema.parse({ version: 1 }));
  return home;
}
