import type { Input } from "./dream-ledger.ts";
import { templateKey } from "./origin.ts";

const heading = /^(?:【[^】]+】|\[[^\]]+\])/u;
const incident =
  /异常|报错|故障|宕机|不可用|超时|排查|告警|受影响|影响范围|建议暂停|可能影响|降级|恢复正常|outage|incident/iu;
const statusUpdate = (text: string) =>
  incident.test(text) &&
  !/(?:长期规范|排查手册|排查流程|告警规则|异常处理规范|故障处理流程)/u.test(text);
const project =
  /(?:^|【|】|[\s，。])([\p{L}\d_-]{1,16}项目|项目[：:]?[a-zA-Z\d_-]+|项目[甲乙丙丁])/gu;
const serviceObject =
  /(?:^|【|】|[\s，。])([a-zA-Z][\w.-]{2,}|[\p{Script=Han}]{2,6})(?:服务|网关|平台|系统)/gu;
const identifiers = (text: string) =>
  new Set(
    (text.match(/[a-zA-Z][a-zA-Z0-9_.-]{3,}|[\p{Script=Han}]{2,8}(?=服务|网关|系统|平台)/gu) ?? [])
      .filter(
        (term) =>
          !/^(?:service|system|error|timeout|please|check|当前|这个|该项|这个是|相关|线上|后台|部分|所有|生产|正在排查)$/iu.test(
            term,
          ),
      )
      .map((term) => term.toLowerCase()),
  );
const time = ({ note }: Input) => note.sent ?? note.at;
export function events(inputs: Input[]) {
  const rooms = new Map<string, Input[]>();
  return [...inputs]
    .sort((left, right) => time(left) - time(right))
    .map((item) => {
      const { note, text } = item;
      if (note.journal !== "dws" || !note.audience) return item;
      const room = JSON.stringify([note.grant, note.audience]);
      const recent = (rooms.get(room) ?? []).filter((entry) => time(item) - time(entry) <= 90000);
      const names = identifiers(text);
      const parent = recent.find(
        (entry) => (entry.note.message ?? entry.note.segment) === note.reply,
      );
      const roots = new Map<string, Input>();
      for (const entry of recent) {
        if (!entry.event || time(item) - entry.event.start > 90000) continue;
        const overlap = entry.event.names.some((name) => names.has(name));
        if (names.size && !overlap) continue;
        if (
          parent
            ? entry === parent
            : !note.reply &&
              statusUpdate(text) &&
              (overlap ||
                (!names.size && /^(?:该服务|这个故障|此问题|请排查|建议暂停|可能影响)/u.test(text)))
        )
          roots.set(entry.event.id, entry);
      }
      const match = roots.size === 1 ? [...roots.values()][0].event : undefined;
      const event =
        match ??
        (statusUpdate(text)
          ? { id: note.key, start: time(item), names: [...names], title: text }
          : undefined);
      const result = { ...item, event };
      rooms.set(room, [...recent, result]);
      return result;
    });
}

export function role(text: string) {
  const body = text.replace(heading, "").trim();
  if (
    /转述|转发|据说|听说|据悉|原话|摘自|引用自|同事说|他表示|转引|复述|转载|据.{1,10}(?:反馈|透露|所说)|^(?:>|引用)|forwarded|reportedly/iu.test(
      body,
    )
  )
    return "relay";
  if (
    /执行回传|执行结果|按要求完成|已按要求|操作回执|任务回报|worker_done|execution report/iu.test(
      body,
    )
  )
    return "receipt";
  return /独立(?:验证|核验|复核)|实测|独立复现|independently verified/iu.test(body)
    ? "verification"
    : "original";
}

// Multiset bigrams retain frequency on repeated templates. Never discard a changed
// number or negation as an exact duplicate: it may be a conflicting revision.
export function signature(text: string) {
  const body = templateKey(
    [
      ...new Set(
        text
          .replace(heading, "")
          .replace(/^(?:独立(?:验证|核验|复核)|实测|独立复现|independently verified)[：:\s]*/iu, "")
          .split(/[。；\n]/u),
      ),
    ].join("。"),
  );
  const grams = new Map<string, number>();
  for (let index = 1; index < body.length; index++) {
    const term = body.slice(index - 1, index + 1);
    grams.set(term, (grams.get(term) ?? 0) + 1);
  }
  return { body, grams };
}
type Signature = ReturnType<typeof signature>;
export function sameOrigin(left: Signature, right: Signature) {
  if (left.body === right.body) return true;
  const size = left.body.length + right.body.length - 2;
  if (
    Math.min(left.body.length, right.body.length) < 20 ||
    2 * (Math.min(left.body.length, right.body.length) - 1) < size * 0.88
  )
    return false;
  let overlap = 0;
  for (const [term, count] of left.grams) overlap += Math.min(count, right.grams.get(term) ?? 0);
  return 2 * overlap >= size * 0.88;
}

// Resolve the whole batch before inspecting any subset of citations. A relay
// between two copies must not make the two ends independent.
export function lineage(inputs: Input[]) {
  const signatures = inputs.map((item) => signature(item.text));
  const roots = inputs.map((_, index) => index);
  function root(index: number) {
    while (roots[index] !== index) {
      roots[index] = roots[roots[index]];
      index = roots[index];
    }
    return index;
  }
  for (const [index, current] of inputs.entries()) {
    for (let earlier = 0; earlier < index; earlier++) {
      const previous = inputs[earlier];
      if (
        (current.episodeKey && current.episodeKey === previous.episodeKey) ||
        (current.event && current.event.id === previous.event?.id) ||
        (current.note.evidence ?? current.note.segment) ===
          (previous.note.evidence ?? previous.note.segment) ||
        sameOrigin(signatures[earlier], signatures[index])
      )
        roots[root(index)] = root(earlier);
    }
  }
  return inputs.map((item, index) => ({ ...item, root: inputs[root(index)].note.key }));
}

const temporary =
  /临时|本轮|本次|此次|仅今天|今天先|这次|暂时|截至|限时|本周|过渡期|暂定|先按|暂用|今日|temporary|this run/iu;
const tentative = /建议|考虑|推测|猜测|可能|预计|尚未|待定|拟定|或许|proposed|might/iu;
const limit =
  /仅限|只能|只允许|仅允许|仅保留|只保留|只支持|仅支持|仅用于|不得|禁止|唯一|一律|严禁|必须且只能|\bonly\b/iu;
const condition =
  /(?:离线|在线|断网|预发|生产环境|测试环境|灰度|管理员|只读|未登录|登录后|默认情况下|(?:如果|当|仅在|若)[^，。；]{1,16}(?:时|下|才|(?=，)))/gu;
const normalize = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/断网/gu, "离线")
    .replace(/(?:只能|只允许|仅允许)/gu, "仅限")
    .replace(/[\s，,。]/gu, "");
export function unsupported(claim: string, cited: Input[]) {
  if (cited.length < 2) return "insufficient_origin";
  const texts = cited.map((item) => item.text);
  if (texts.some((text) => ["relay", "receipt"].includes(role(text)))) return "derived_origin";
  if (cited.some((item) => item.event || statusUpdate(item.text))) return "incident_only";
  if (temporary.test(claim) || texts.some((text) => temporary.test(text))) return "temporary_scope";
  if (tentative.test(claim) || texts.some((text) => tentative.test(text)))
    return "unsupported_inference";
  const target = normalize(claim);
  const sources = texts.map(normalize);
  const objects = new Set(
    texts.flatMap((text) =>
      [...text.replace(heading, "").matchAll(serviceObject)].map((match) => match[1]),
    ),
  );
  if (objects.size > 1) return "object_mismatch";
  if (
    /必须|强制|务必/u.test(claim) &&
    !texts.some((text) => /必须|强制|务必|规定|须|要求/u.test(text))
  )
    return "unsupported_obligation";
  for (const qualifier of claim.match(condition) ?? [])
    if (!sources.some((source) => source.includes(normalize(qualifier))))
      return "unsupported_condition";
  const negative =
    /(?:不允许|不能|不支持|不包含|不需要|不得|禁止|无需|不可|不保留|禁用|关闭|取消|不再)/u;
  if (negative.test(target) !== sources.some((source) => negative.test(source)))
    return "polarity_mismatch";
  const projects = new Set(
    texts.flatMap((text) =>
      [...text.matchAll(project)]
        .map((match) => match[1])
        .filter((name) => !["本项目", "该项目"].includes(name)),
    ),
  );
  if (
    projects.size > 1 ||
    [...projects].some((name) => !claim.includes(name)) ||
    [...claim.matchAll(project)].some(
      (match) => !sources.some((source) => source.includes(match[1])),
    )
  )
    return "object_mismatch";
  for (const text of texts) {
    for (const qualifier of text.match(condition) ?? [])
      if (!target.includes(normalize(qualifier))) return "missing_condition";
  }
  if (limit.test(claim) || texts.some((text) => limit.test(text))) {
    if (!sources.some((source) => source.replace(heading, "").replace(/。$/u, "") === target))
      return "unsupported_restriction";
  }
  const boundaries =
    /[a-zA-Z][\w.-]{2,}|[-+]?\d+(?:\.\d+)?%?|始终|永久|所有|全部|全局|任何|长期|自动|无需|完全|必然|一律|默认|始终有效/gu;
  const supportedTokens = new Set(texts.flatMap((text) => text.match(boundaries) ?? []));
  for (const token of claim.match(boundaries) ?? [])
    if (!supportedTokens.has(token)) return "unsupported_scope";
  const terms = [...signature(claim).grams.keys()];
  const bodies = texts.map(templateKey);
  if (!terms.length || bodies.some((body) => !terms.some((term) => body.includes(term))))
    return "unsupported_object";
  const supported = terms.filter((term) => bodies.some((body) => body.includes(term)));
  if (supported.length < terms.length * 0.4) return "unsupported_inference";
  for (const part of claim.split(/[，。；、]|并且|以及|同时|和/u)) {
    const keys = [...signature(part).grams.keys()];
    if (keys.length && !keys.some((term) => supported.includes(term)))
      return "unsupported_inference";
  }
  return undefined;
}
