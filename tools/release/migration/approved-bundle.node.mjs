import test from "node:test";
import assert from "node:assert/strict";
import { authenticatedReceipt } from "./approved-bundle.mjs";
const repo = "example/lab",
  sha = "a".repeat(40);
function check(reviews) {
  return authenticatedReceipt(repo, 1, [9], (p) => {
    if (p.includes("/contents/"))
      return {
        type: "file",
        content: Buffer.from(JSON.stringify({ repository: repo, decision: "approve" })).toString(
          "base64",
        ),
      };
    if (p.includes("/reviews?")) return reviews;
    return {
      state: "open",
      user: { id: 1 },
      head: { sha, repo: { full_name: repo } },
      base: { ref: "main" },
    };
  });
}
test("approver identity is authoritative and a stale or withdrawn review cannot grant approval", () => {
  const r = { user: { id: 9 }, state: "APPROVED", commit_id: sha, id: 7 };
  assert.equal(check([r]).reviewer, 9);
  for (const rows of [
    [{ ...r, user: { id: 1 } }],
    [{ ...r, commit_id: "old" }],
    [r, { ...r, state: "DISMISSED" }],
    [r, { ...r, state: "CHANGES_REQUESTED" }],
  ])
    assert.throws(() => check(rows));
});
