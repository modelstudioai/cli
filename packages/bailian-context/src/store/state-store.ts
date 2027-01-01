import { existsSync } from "node:fs";
import {
  assertEvalIsolation,
  ConfigSchema,
  createDefaultConfig,
  createDefaultInbox,
  createDefaultState,
  getPctxPaths,
  InboxSchema,
  readJsonSafe,
  StateSchema,
  writeJsonAtomic,
  type InboxItem,
  type PctxConfig,
  type PctxInbox,
  type PctxPaths,
  type PctxState,
} from "../shared/index.ts";
import { initPctxHome } from "./init.ts";

export class StateStore {
  readonly paths: PctxPaths;

  constructor(homeOverride?: string) {
    this.paths = getPctxPaths(homeOverride);
  }

  ensureInitialized(): void {
    if (!existsSync(this.paths.config)) {
      initPctxHome({ home: this.paths.home });
    }
  }

  loadConfig(): PctxConfig {
    const raw = readJsonSafe<unknown>(this.paths.config);
    const parsed = raw ? ConfigSchema.parse(raw) : createDefaultConfig();
    assertEvalIsolation({ targetHome: this.paths.home, config: parsed });
    return parsed;
  }

  saveConfig(config: PctxConfig): void {
    const valid = ConfigSchema.parse(config);
    assertEvalIsolation({ targetHome: this.paths.home, config: valid });
    // Enforce 0o600 permissions whenever config.json stores an API key
    const mode = valid.bailian.apiKey || valid.controls?.sensitiveTerms?.length ? 0o600 : undefined;
    writeJsonAtomic(this.paths.config, valid, { mode });
  }

  loadState(): PctxState {
    const raw = readJsonSafe<unknown>(this.paths.state);
    if (!raw) return createDefaultState();
    return StateSchema.parse(raw);
  }

  saveState(state: PctxState): void {
    const valid = StateSchema.parse(state);
    writeJsonAtomic(this.paths.state, valid);
  }

  updateState(updater: (state: PctxState) => void): PctxState {
    const state = this.loadState();
    updater(state);
    this.saveState(state);
    return state;
  }

  loadInbox(): PctxInbox {
    const raw = readJsonSafe<unknown>(this.paths.inbox);
    if (!raw) return createDefaultInbox();
    return InboxSchema.parse(raw);
  }

  saveInbox(inbox: PctxInbox): void {
    const valid = InboxSchema.parse(inbox);
    writeJsonAtomic(this.paths.inbox, valid);
  }

  addInboxItem(item: InboxItem): PctxInbox {
    const inbox = this.loadInbox();
    const exists = inbox.items.some((existing) => existing.id === item.id);
    if (!exists) {
      inbox.items.push(item);
      this.saveInbox(inbox);
    }
    return inbox;
  }
}
