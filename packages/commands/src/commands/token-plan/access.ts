import type { Client } from "bailian-cli-core";
import type { loadAccount } from "./account/get.ts";
import { organization } from "./invite.ts";
import { usage } from "./execution.ts";

type Account = Awaited<ReturnType<typeof loadAccount>>;
export async function seatAccess(client: Client, account?: Account, orgId?: string) {
  const memberships = account?.organizations ?? [];
  const target =
    orgId ??
    (memberships.length === 1
      ? memberships[0]?.orgId
      : memberships.length
        ? await organization(client).catch(() => null)
        : null);
  const matches = memberships.filter((item) => target && item.orgId === target);
  const membership = matches.length === 1 ? matches[0] : undefined;
  const active =
    !account?.isDeleted &&
    (!membership?.memberStatus ||
      ["ACTIVE", "ENABLE", "ENABLED", "NORMAL"].includes(membership.memberStatus));
  const role = active ? (membership?.roleCode ?? "unknown") : "unknown";
  return {
    self: account && !account.isDeleted ? account.accountId : null,
    organizationWide: role === "ORG_ADMIN" || role === "ORG_OWNER",
    role,
    membership: active ? membership : undefined,
  };
}
export function checkCaller(account: Account, caller: unknown) {
  if (account.isDeleted || (caller && caller !== account.accountId))
    usage("Verify the active account / 请核对当前账号与调用身份");
}
