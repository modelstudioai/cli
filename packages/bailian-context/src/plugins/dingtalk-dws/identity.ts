import { z } from "zod";
import type { DwsCommandRunner } from "./runner.ts";

type Row = Record<string, unknown>;
const identifier = (value: unknown) =>
  typeof value === "string" && value.length <= 512 && /^[^\s\0]+$/u.test(value) ? value : undefined;
// Never compare a raw user ID to an OpenDingTalkId, even if the strings match.
const identities = new WeakMap<
  DwsCommandRunner,
  Map<string, { until: number; value: Promise<string | undefined> }>
>();
export async function openIdentity(
  runner: DwsCommandRunner,
  profile: string | undefined,
  rows: unknown[],
) {
  if (!profile || !rows.some((row) => identifier((row as Row | null)?.senderOpenDingTalkId)))
    return;
  const [corp, user, ...extra] = profile.split(":");
  if (!corp || !user || extra.length) return;
  let cache = identities.get(runner);
  if (!cache) identities.set(runner, (cache = new Map()));
  const prior = cache.get(profile);
  if (prior && prior.until > Date.now()) return prior.value;
  const read = async () => {
    try {
      const res = await runner.exec(
        ["contact", "user", "get-self", "--profile", profile, "--format", "json"],
        5000,
      );
      if (res.exitCode !== 0) return;
      const { result } = z
        .object({
          success: z.literal(true),
          result: z.array(
            z.object({
              orgEmployeeModel: z.object({
                corpId: z.string(),
                userId: z.string(),
                openDingTalkId: z.string(),
              }),
            }),
          ),
        })
        .parse(JSON.parse(res.stdout));
      const matches = result
        .map((r) => r.orgEmployeeModel)
        .filter((e) => e.corpId === corp && e.userId === user);
      if (matches.length === 1) return identifier(matches[0]!.openDingTalkId);
    } catch {
      /* No personal attribution when the directory is unavailable. */
    }
    return;
  };
  const result = read();
  const entry = { until: Date.now() + 60_000, value: result };
  cache.set(profile, entry);
  if (await result) entry.until = Date.now() + 3600_000;
  return result;
}
export function identify(row: Row, profile: string | undefined, ownOpen?: string) {
  const owner = profile?.split(":")[1];
  const user = identifier(row.senderId),
    open = identifier(row.senderOpenDingTalkId);
  const ambiguous =
    !profile ||
    !/^[^:]+:[^:]+$/u.test(profile) ||
    (row.senderId != null && !user) ||
    (row.senderOpenDingTalkId != null && (!open || !ownOpen)) ||
    (!!user && !!open && (user === owner) !== (open === ownOpen)) ||
    (row.isSelf != null && row.isSelf !== (user ? user === owner : !!open && open === ownOpen));
  const fromSelf =
    !ambiguous &&
    !!owner &&
    (row.senderId == null || user === owner) &&
    (row.senderOpenDingTalkId == null ? user === owner : !!open && open === ownOpen) &&
    (row.isSelf == null || row.isSelf === true);
  return {
    senderId: fromSelf ? owner : open ? "open:" + open : user,
    isSelf: fromSelf,
    identityUnknown: ambiguous || (!user && !open),
    replyTo: identifier(row.replyTo),
    quoted:
      !!row.replyTo ||
      !!row.botId ||
      !!row.robotCode ||
      row.isBot === true ||
      row.isRobot === true ||
      !!row.quotedMessage ||
      row.quoted === true ||
      row.isQuoted === true ||
      !!row.forwardedMessage ||
      row.isForwarded === true ||
      !!row.quoteId,
    withdrawn: row.withdrawn === true || row.isWithdrawn === true || row.recalled === true,
    externalShare: typeof row.canShareExternally === "boolean" ? row.canShareExternally : undefined,
  };
}
