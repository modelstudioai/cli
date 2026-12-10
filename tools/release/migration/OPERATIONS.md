# Prepared release candidate

Release engineering candidate. Keep manual Publish selected for production. The two workflows added by this candidate dispatch from main. Build uses read-only contents and records a seven-day, attempt-specific artifact. The optional delivery workflow stages the immutable objects, then promotes OSS, GitHub and npm in that order. A dedicated promote dispatch resumes a previously staged release. Each phase revalidates the approval and full bundle.

## Approval and repair

1. Dispatch Prepare release bundle for stable, or choose channel and the intended npm tag. Save the full source SHA, successful run ID, attempt, artifact ID, service artifact SHA-256 and the SHA-256 of manifest.json.
2. Prepare a separate same-repository receipt PR against main with a root-level release-approval.json. Include repository, decision (approve), source, digest (sha256: followed by the manifest digest), runId, attempt, artifactId and artifactDigest (sha256: followed by the Actions digest). The numeric fields are JSON numbers. An independent allowlisted reviewer must approve this exact receipt commit. Keep the receipt PR open. Never merge the receipt as part of release.
3. In an approved future pilot, drain all previously queued/running manual Publish runs before entry selection changes. Review production authorization for historical workflow revisions as well. Both updated entry points acquire a durable tag named release-ownership/VERSION before destination writes. The prepared path rechecks the reviewed bytes per job. Keep claim tags.
4. Repair by dispatching the prepared delivery against the same open receipt, selecting one destination and an exact package name or asset basename. The process checks authoritative remote contents before and after creation. A conflict or missing/expired artifact stops recovery. Never rebuild to replace approved bytes. Legacy execution cannot assume a prepared claim. Immutable-only repair after main advances currently requires engineering reconciliation.
5. Approval/permission setup, dispatch, and integration with real destinations require separate rollout. No external resource or credential is provisioned by this candidate.

## Scope of delivery

| Destination | Implemented | Remaining before live pilot |
| --- | --- | --- |
| npm | Read immutable package integrity, publish an exact approved tarball with provenance to a version-specific staging tag, reconcile lost responses | Seven-tag promotion uses individually journaled grants; configure and verify registry-side provenance and dedicated environment-bound dist-tag trust |
| GitHub | Release tag pinned to source, versioned release/prerelease, each of nine archives plus SHA256SUMS without clobber | Qualification of staged asset upload and guarded forward-only rolling rename against the live API; historical workflow restrictions |
| OSS | Immutable objects and conditional channel/static pointers via proposed FC v2; source prepare sequence governs repair | Deploy authoritative digest and signed conditions, linearizable promotion journal, and one readable head for both stable manifests |
| Skills | Existing independent skills/** push workflow stays separate | No release dispatch triggers this flow |
| Recovery | Claimed version, independently reviewed source and manifest digest, per-item delivery | Qualify authoritative phase receipts and reconciliation after main advancement |

The existing FC release-prepare/release-finalize signs content-type and checks length. It cannot meet the v2 observation/conditional-update contract. A backend must reject mismatched release identity, digest or generation before issuing write authority, enforce that authority at the object store, and preserve a durable result for ambiguous responses. Stable pointer pairs need a transactional or journaled server-side operation. A same-size object is insufficient evidence.

## Promotion service deployment contract

The source repository of the FC function named `bailian-docs-llm-wiki-crawl` has not been verified. The CLI contains its legacy client. The reference transition functions in promotion-ledger.mjs and stable-pair.mjs belong behind a verified OIDC endpoint; they are not deployed by this branch.

- The FC service must derive repository, approved source/digest, original run number, originating workflow, job role, audience, and canonical GitHub review from trusted identities. Reject arbitrary destinations or grants supplied by a runner. Bind the journal namespace to the repository across all channels and both modes.
- promotion-begin must verify every expected immutable object independently, then atomically reserve the generation. Concurrent transactions must use a linearizable compare-and-swap or equivalent. Never expire a pending write grant to give the same command to a second writer. The server must re-observe outstanding grants after a runner crash, including the uniquely named retained GitHub asset, and seal a phase only after independently observing every destination. An uncertain and still unobservable write requires authoritative operator reconciliation; leave the generation blocked.
- For stable OSS readers, both public names must resolve through the same committed head. Stage both immutable payloads and use one compare-and-swap for that head. Where the CDN serves independently overwritten root objects, the service must reject activation until both readers support this contract. A reader doing separate GETs across a completed switch may still see different generations; use the generation identifier for a coherent snapshot.
- GitHub rolling promotion keeps the old asset under its content digest. There can be an interval without the canonical filename between the two renames. Resume forward from the staged asset. Do not delete or reupload the previous bytes.
- Configure npm dist-tag OIDC only for the promotion job's existing production environment. Its trusted publisher must have tag management explicitly allowed. The immutable npm job requires direct publish and provenance. Verify trusted publisher matching does not confer tag access on the staging job. Require an npm CLI supporting OIDC dist-tags. No credentials or environment settings are changed by this candidate.
