import { Registry, type Evidence } from "./registry.ts";
import { id, keyOf } from "./store.ts";

export interface Claim {
  subject: string;
  predicate: string;
  scope: string;
  valueHash: string;
  from: number;
  until: number;
}
interface Fact extends Claim {
  key: string;
  group: string;
  state: "review" | "active" | "conflict" | "withdrawn";
  refs: string[];
  replaces?: string;
}
export class Facts {
  constructor(readonly registry: Registry) {}
  get store() {
    return this.registry.store;
  }
  propose(claim: Claim, proof: Evidence, replaces?: string) {
    return this.store.atomic(() => {
      this.registry.verify(proof, ["read", "retain"]);
      if (
        !claim.subject ||
        !claim.predicate ||
        !claim.scope ||
        !Number.isFinite(claim.from) ||
        !(claim.until > claim.from) ||
        claim.until > proof.until ||
        !/^[0-9a-f]{64}$/.test(claim.valueHash)
      )
        throw Error("invalid_claim");
      const group = keyOf(claim.subject, claim.predicate, claim.scope);
      const facts = this.store
        .all<Fact>("fact")
        .filter(
          (row) =>
            row.group === group &&
            row.state !== "withdrawn" &&
            row.from < claim.until &&
            row.until > claim.from,
        );
      if (replaces && !facts.some((row) => row.key === replaces)) throw Error("old_version");
      const same = facts.find(
        (row) =>
          row.valueHash === claim.valueHash && row.from === claim.from && row.until === claim.until,
      );
      if (same)
        return this.store.put("fact", same.key, {
          ...same,
          refs: [...new Set([...same.refs, proof.key])],
        });
      const conflicts = facts.filter(
        (row) => row.valueHash !== claim.valueHash && row.key !== replaces,
      );
      for (const row of conflicts) this.store.put("fact", row.key, { ...row, state: "conflict" });
      const key = id();
      return this.store.put<Fact>("fact", key, {
        ...claim,
        key,
        group,
        refs: [proof.key],
        replaces,
        state: conflicts.length ? "conflict" : "review",
      });
    });
  }
  supports(row: Fact) {
    return row.refs.filter((ref) => {
      try {
        this.registry.verify(this.store.require("evidence", ref));
        return true;
      } catch {
        return false;
      }
    });
  }
  approve(key: string, actor: string) {
    this.store.atomic(() => {
      const row = this.store.require<Fact>("fact", key);
      if (
        !actor ||
        row.state !== "review" ||
        !this.supports(row).length ||
        row.until <= this.store.now()
      )
        throw Error("review_required");
      if (row.replaces) {
        const old = this.store.require<Fact>("fact", row.replaces);
        if (old.state !== "active" || old.from > row.from) throw Error("conflict");
        this.store.put("fact", old.key, { ...old, until: row.from });
      }
      this.store.put("fact", key, { ...row, state: "active", actor });
    });
  }
  active() {
    const now = this.store.now();
    return this.store
      .all<Fact>("fact")
      .filter((row) => row.state === "active" && row.from <= now && now < row.until)
      .map((row) => ({ ...row, refs: this.supports(row) }))
      .filter((row) => row.refs.length > 0);
  }
}
