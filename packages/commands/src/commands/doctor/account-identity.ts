import {
  localizedHeadline,
  DoctorReason,
  DoctorStatus,
  maskToken,
  unwrapConsoleResponse,
  type CommandContext,
  type DoctorCheckResult,
  type LocalizedText,
} from "bailian-cli-core";

type Surface = Pick<CommandContext, "client" | "localize">;
type Finding = Omit<DoctorCheckResult, "id" | "section" | "scope">;

/** Console login snapshot used for account id / main-account display (not BSS). */
export const LOGIN_INFO_API = "zeldaEasy.cornerstone-portal.cs-console.loginInfo";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Parse loginInfo.sessionInfo without retaining the session blob. */
function sessionMeta(sessionInfo: unknown): { userType?: string; accountFrozen?: boolean } {
  const raw = stringField(sessionInfo);
  if (!raw) return {};
  try {
    const parsed = asRecord(JSON.parse(raw));
    if (!parsed) return {};
    const frozen = stringField(parsed.accountFrozen);
    const userType = stringField(parsed.userType);
    return {
      ...(userType ? { userType } : {}),
      ...(frozen === "0" || frozen === "1" ? { accountFrozen: frozen === "1" } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Read masked account id and main-account relationship from Console loginInfo.
 * Never surfaces sessionInfo / cookies / signatures in evidence, and never a full
 * uid in `structured` either: the report is persisted to
 * `~/.bailian/doctor/last-report.json` and attached to tickets, so the machine
 * view keeps the same masked shape as {@link IdentityView.accountMasked}. The
 * account *relationship* is kept because it is a verdict, not an identifier.
 */
export async function readAccountIdentity({ client, localize }: Surface): Promise<Finding> {
  const payload = asRecord(unwrapConsoleResponse(await client.console(LOGIN_INFO_API, {})));
  const aliyun = asRecord(payload?.aliyun);
  const uid = stringField(aliyun?.uid);
  if (!uid) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      ...localizedHeadline(localize, {
        "en-US": "loginInfo returned no account uid",
        "zh-CN": "loginInfo 未返回账号 uid",
      }),
      evidence: [
        localize({
          "en-US": "Console loginInfo succeeded without aliyun.uid",
          "zh-CN": "控制台 loginInfo 成功但缺少 aliyun.uid",
        }),
      ],
    };
  }

  // A missing `parentUid` is not evidence of a main account. Coercing it to the
  // current uid turns every sub-account whose response omits the field into a
  // reported main account, so the relation stays explicitly unverified instead.
  const reportedParentUid = stringField(aliyun?.parentUid);
  const relationKnown = reportedParentUid !== undefined;
  const loginStatus = stringField(payload?.loginStatus);
  const meta = sessionMeta(aliyun?.sessionInfo);
  const isMainAccount = relationKnown ? uid === reportedParentUid : null;
  const maskedUid = maskToken(uid);
  const maskedParent = relationKnown ? maskToken(reportedParentUid) : undefined;
  const roleText: LocalizedText = !relationKnown
    ? {
        "en-US": "main-account relation unverified",
        "zh-CN": "主账号关系未核验",
      }
    : isMainAccount
      ? { "en-US": "main account", "zh-CN": "主账号" }
      : {
          "en-US": `sub-account under ${maskedParent}`,
          "zh-CN": `子账号（主账号 ${maskedParent}）`,
        };
  const frozen = meta.accountFrozen === true;
  const evidence = [
    localize({
      "en-US": `uid ${maskedUid}`,
      "zh-CN": `uid ${maskedUid}`,
    }),
    ...(relationKnown
      ? [
          localize({
            "en-US": isMainAccount
              ? `parent uid ${maskedParent} (same as uid)`
              : `parent uid ${maskedParent}`,
            "zh-CN": isMainAccount
              ? `主账号 uid ${maskedParent}（与当前相同）`
              : `主账号 uid ${maskedParent}`,
          }),
        ]
      : [
          // Say what is missing rather than printing the current uid in its place.
          localize({
            "en-US": "loginInfo returned no parentUid; the relation was not inferred",
            "zh-CN": "loginInfo 未返回 parentUid，未推断账号关系",
          }),
        ]),
    ...(meta.userType
      ? [
          localize({
            "en-US": `userType ${meta.userType}`,
            "zh-CN": `userType ${meta.userType}`,
          }),
        ]
      : []),
    ...(loginStatus
      ? [
          localize({
            "en-US": `loginStatus ${loginStatus}`,
            "zh-CN": `loginStatus ${loginStatus}`,
          }),
        ]
      : []),
    ...(meta.accountFrozen !== undefined
      ? [
          localize({
            "en-US": frozen ? "accountFrozen yes" : "accountFrozen no",
            "zh-CN": frozen ? "账号已冻结" : "账号未冻结",
          }),
        ]
      : []),
  ];

  return {
    status: frozen ? DoctorStatus.Warn : relationKnown ? DoctorStatus.Pass : DoctorStatus.Unknown,
    reason: frozen || relationKnown ? null : DoctorReason.Inconclusive,
    ...localizedHeadline(localize, {
      "en-US": `${maskedUid} · ${typeof roleText === "string" ? roleText : roleText["en-US"]}${frozen ? " · frozen" : ""}`,
      "zh-CN": `${maskedUid} · ${typeof roleText === "string" ? roleText : roleText["zh-CN"]}${frozen ? " · 已冻结" : ""}`,
    }),
    evidence,
    structured: {
      uid_masked: maskedUid,
      // null, never the current uid: an absent parentUid means the relation was
      // not reported, and a persisted report must not read as a main account.
      parent_uid_masked: maskedParent ?? null,
      is_main_account: isMainAccount,
      ...(meta.userType ? { user_type: meta.userType } : {}),
      ...(loginStatus ? { login_status: loginStatus } : {}),
      ...(meta.accountFrozen !== undefined ? { account_frozen: meta.accountFrozen } : {}),
    },
  };
}
