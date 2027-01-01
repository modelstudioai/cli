// Strip only framed automation. A worker task is delegated content, even when
// the host serializes it as a user turn.
export function originalTurn(raw: string) {
  const body = raw
    .replace(
      /^(?:\[Agent mail\.|──── From: (?:ORCA_SESSION_ID:|[^\r\n]+ \((?:worker_done|handoff|status|escalation|question|reply|task_update|check_in)\) ────))[\s\S]*$/imu,
      "",
    )
    .replace(/<(SOUL|MEMORY|soul_context|memory_context)\b[^>]*>[\s\S]*?<\/\1>/giu, "\n")
    .replace(
      /^#{1,4}\s+(?:SOUL|MEMORY)\.md\b[^\n]*\n[\s\S]*?(?=^#{1,4}\s+(?:User request|用户问题|用户请求)\s*$|(?![\s\S]))/gimu,
      "\n",
    )
    .replace(
      /<(pctx_bootstrap|pctx_recall|environment_context|orca_notification|worker_report|runtime_snapshot|evaluation_result|task_notification|system-reminder)\b[^>]*>[\s\S]*?<\/\1>/giu,
      "\n",
    )
    .replace(
      /^You are working inside Orca,\s*a multi-agent IDE\.(?:\s*You are a dispatched worker\.|[\s\S]{0,800}?\bYour (?:task|Orca session|coordinator's Orca session) ID is:)[\s\S]*$/imu,
      "",
    )
    .replace(
      /^Message Type: (?:MESSAGE|FINAL_ANSWER)\s+Task name:[^\n]*\nSender:[^\n]*\nPayload:[\s\S]*$/mu,
      "",
    )
    .replace(
      /^(?:\[Orca\] (?:Worker|Task) [\w-]+ (?:completed|failed)|orca orchestration (?:send|task-update) --from |(?:Your (?:Orca session|task) ID is|Your coordinator's Orca session ID is): |(?:system|developer): You are (?:an?|the) |=== (?:CLI COMMANDS|AFTER YOU SEND worker_done) ===).*$/gimu,
      "",
    );
  return body === raw ? raw : body.trim();
}
export function templateKey(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(
      /(?:\b[0-9a-f]{8,}\b|\b(?:task|ctx)_[a-z\d]+|\d{4}-\d\d-\d\d|\d{1,2}:\d\d|(?:任务|批次|工单|run|build|#)\s*\d+)/gu,
      "#",
    )
    .replace(/[\p{P}\s]/gu, "");
}
export function directSubject(text: string) {
  return (
    !!text.trim() &&
    !/(?:团队|全员|我们|大家|同事|客户|朋友|他人|[他她]的|代写|替.+写|机器人|自动化|^>|^system:|^assistant:|^developer:|^bot:|\b(?:team|we|they|he|she|colleague|draft|automation)\b)/imu.test(
      text,
    ) &&
    !/(?:转述|转发|代拟|代发|引用|原话|据说|[他她]说|同事说|[“”「」"‘’]|(?:说|写道|表示)[：:]|^>|forwarded|quoted|said:)/imu.test(
      text,
    )
  );
}
