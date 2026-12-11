import test from "node:test";
import assert from "node:assert/strict";
import { authenticatedReceipt } from "./approved-bundle.mjs";
const repo = "example/lab",
  sha = "a".repeat(40);
function check(reviews, base = { ref: "main" }, head = sha) {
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
      head: { sha: head, repo: { full_name: repo } },
      base,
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

test("main may advance beneath an open approved receipt; changing its head or target invalidates recovery", () => {
  const review = { user: { id: 9 }, state: "APPROVED", commit_id: sha, id: 7 };
  const advanced = { ref: "main", sha: "c".repeat(40) };
  assert.equal(check([review], advanced).reviewCommit, sha);
  assert.throws(() => check([review], advanced, "d".repeat(40)));
  assert.throws(() => check([review], { ...advanced, ref: "other" }));
});
