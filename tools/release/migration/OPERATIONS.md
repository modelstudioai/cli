# Prepared release candidate

Release engineering candidate. Keep manual Publish selected for production. The two workflows added by this candidate dispatch from main. Build uses read-only contents and records a seven-day, attempt-specific artifact. The optional delivery workflow stages immutable objects; final promotion gates below are open.

## Approval and repair

1. Dispatch Prepare release bundle for stable, or choose channel and the intended npm tag. Save the full source SHA, successful run ID, attempt, artifact ID, service artifact SHA-256 and the SHA-256 of manifest.json.
2. Prepare a separate same-repository receipt PR against main with a root-level release-approval.json. Include repository, decision (approve), source, digest (sha256: followed by the manifest digest), runId, attempt, artifactId and artifactDigest (sha256: followed by the Actions digest). The numeric fields are JSON numbers. An independent allowlisted reviewer must approve this exact receipt commit. Keep the receipt PR open. Never merge the receipt as part of release.
3. In an approved future pilot, drain all previously queued/running manual Publish runs before entry selection changes. Review production authorization for historical workflow revisions as well. Both updated entry points acquire a durable tag named release-ownership/VERSION before destination writes. The prepared path rechecks the reviewed bytes per job. Keep claim tags.
4. Repair by dispatching the prepared delivery against the same open receipt, selecting one destination and an exact package name or asset basename. The process checks authoritative remote contents before and after creation. A conflict or missing/expired artifact stops recovery. Never rebuild to replace approved bytes. Legacy execution cannot assume a prepared claim. Immutable-only repair after main advances currently requires engineering reconciliation.
5. Approval/permission setup, dispatch, and integration with real destinations require separate rollout. No external resource or credential is provisioned by this candidate.

## Scope of delivery

| Destination | Implemented | Remaining before live pilot |
| --- | --- | --- |
| npm | Read immutable package integrity, publish an exact approved tarball with provenance to a version-specific staging tag, reconcile lost responses | Guarded promotion of all seven stable/channel tags; registry-side provenance verification and real trust mapping |
| GitHub | Release tag pinned to source, versioned release/prerelease, each of nine archives plus SHA256SUMS without clobber | Guarded channel-sync-release rolling release; immutability across earlier workflow versions |
| OSS | Immutable objects and conditional channel/static pointers via proposed FC v2; source prepare sequence governs repair | FC v2 server supports authoritative digest, signed create-only and conditional replacement with generation, and atomic stable manifest.json/latest.json maintenance |
| Skills | Existing independent skills/** push workflow stays separate | No release dispatch triggers this flow |
| Recovery | Claimed version, independently reviewed source and manifest digest, per-item delivery | Fresh-run integration of production-shaped adapters, explicit final promotion receipt, recovery when main has advanced |

The existing FC release-prepare/release-finalize signs content-type and checks length. It cannot meet the v2 observation/conditional-update contract. A backend must reject mismatched release identity, digest or generation before issuing write authority, enforce that authority at the object store, and preserve a durable result for ambiguous responses. Stable pointer pairs need a transactional or journaled server-side operation. A same-size object is insufficient evidence.
