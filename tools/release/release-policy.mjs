// New Start titles are fixed by the trusted workflow. Earlier titles retain
// their human-review policy, including when an old delivery needs repair.
export const AUTO_TITLE = "准备正式版发布 PR（自动）";
export const MAJOR_TITLE = "准备大版本发布 PR（需开源审批）";

// GitHub checks write access for workflow_dispatch. Bind the original user to
// the Gate record and reruns independently of the major approval list.
export function startPolicy(run) {
  const policy =
    run.display_title === AUTO_TITLE
      ? "automatic"
      : run.display_title === MAJOR_TITLE
        ? "major"
        : null;
  if (!policy) return null;
  if (
    run.workflow_id !== 289580512 ||
    run.actor?.type !== "User" ||
    !Number.isSafeInteger(run.actor.id) ||
    run.actor.id <= 0 ||
    (run.triggering_actor && run.triggering_actor.id !== run.actor.id)
  )
    throw new Error("请由本人从 main 手动发起 Publish，仅原发起人可以重跑。");
  return { policy, initiator: run.actor.id, startId: run.id };
}

export function versionKind(previous, version) {
  const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  if (!stable.test(previous) || !stable.test(version))
    throw new Error("Stable versions must be major.minor.patch");
  const [major, minor, patch] = previous.split(".").map(BigInt);
  if (version === [major, minor, patch + 1n].join(".")) return "patch";
  if (version === [major, minor + 1n, 0n].join(".")) return "minor";
  if (version === [major + 1n, 0, 0].join(".")) return "major";
  return null;
}

export function compareVersions(previous, version, policy = "legacy") {
  const kind = versionKind(previous, version);
  if (policy === "major") {
    if (kind !== "major") throw new Error("大版本只允许下一个主版本 X.0.0，必须先完成开源审批");
  } else if (!["automatic", "legacy"].includes(policy) || !["patch", "minor"].includes(kind)) {
    throw new Error(
      "Automatic releases support the next minor or patch version only. 大版本请单独发起开源审批。",
    );
  }
}

export function validateReleaseDecision(body, previous, version, policy) {
  const lines = body.trim().split(/\r?\n/);
  const kind = versionKind(previous, version);
  compareVersions(previous, version, policy);
  if (
    lines[0] !== "RELEASE_DECISION: " + kind ||
    lines.filter((line) => line.trim().startsWith("RELEASE_DECISION:")).length !== 1
  )
    throw new Error("版本判断缺失、存在待确认事项或与版本不符，请核实是否需走开源审批。");
}

// Only the latest effective decision of each authorized user counts.
// A bare Approve, stale approval or a comment containing a quote cannot clear a major.
export function policyDecision(start, config, pr, version, reviews) {
  const latest = new Map();
  for (const review of reviews) {
    const user = review.user;
    if (
      user?.type !== "User" ||
      user.id === pr.user.id ||
      !config.reviewers.has(user.login.toLowerCase()) ||
      !config.reviewerIds.includes(user.id) ||
      !["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)
    )
      continue;
    if (!latest.has(user.id) || latest.get(user.id).id < review.id) latest.set(user.id, review);
  }
  const current = [...latest.values()].filter((review) => review.commit_id === pr.head.sha);
  if (current.some((review) => review.state === "CHANGES_REQUESTED")) return null;
  const decision = {
    policy: start.policy,
    startId: start.startId,
    initiator: start.initiator,
    candidate: pr.head.sha,
  };
  if (start.policy === "automatic") return decision;
  if (start.policy !== "major") throw new Error("Unexpected release policy");
  for (const review of current.sort((left, right) => right.id - left.id)) {
    if (review.state !== "APPROVED" || !Number.isSafeInteger(review.id) || review.id < 1) continue;
    const match = /^开源审批已通过 v(\d+\.\d+\.\d+) ([A-Za-z0-9][A-Za-z0-9_-]{0,63})$/.exec(
      review.body?.trim() ?? "",
    );
    if (match && match[1] === version)
      return { ...decision, reviewId: review.id, reviewer: review.user.id, reference: match[2] };
  }
  return null;
}

export function releaseSummary({ version, authorization }, pr) {
  const repo = "https://github.com/modelstudioai/cli";
  const previous = authorization?.previous;
  const change = previous
    ? `${previous} → ${version} (${versionKind(previous, version)})`
    : version;
  return [
    `### 发布完成 · ${change}`,
    `[发布 PR #${pr}](${repo}/pull/${pr}) · [GitHub Release v${version}](${repo}/releases/tag/v${version})`,
    "GitHub Release 和 CDN 默认版本已核实，七个 npm 包已全部处理成功。",
    "",
  ].join("\n");
}
