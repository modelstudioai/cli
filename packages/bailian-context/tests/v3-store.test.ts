import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { Catalog } from "../src/v3/store.ts";
it("isolates principals and rolls back the cursor with failed evidence writes", () => {
  const home = mkdtempSync(join(tmpdir(), "catalog-"));
  const owner = new Catalog(home, "test", "owner"),
    other = new Catalog(home, "test", "other");
  try {
    expect(() =>
      owner.atomic(() => {
        owner.put("cursor", "poll", 1);
        owner.atomic(() => owner.put("evidence", "msg", 1));
        throw Error("interrupt");
      }),
    ).toThrow("interrupt");
    expect(owner.get("cursor", "poll")).toBeUndefined();
    expect(owner.get("evidence", "msg")).toBeUndefined();
    owner.put("cursor", "poll", 2);
    expect(other.get("cursor", "poll")).toBeUndefined();
  } finally {
    owner.close();
    other.close();
    rmSync(home, { recursive: true, force: true });
  }
});
