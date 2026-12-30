// All output is public. Build new records from constants and measured numbers.
// Never persist raw CLI events, arguments, paths, identifiers, text or diagnostics.
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const metric = (value) => (/^\d{1,10}$/.test(String(value)) ? count(Number(value)) : null);
const toolTypes = new Map([
  ["file_change", "修改文件"],
  ["mcp_tool_call", "MCP"],
  ["web_search", "搜索"],
  ["collab_tool_call", "协作工具"],
  ["image_view", "查看图片"],
]);
const subjects = new Map([
  ["CHANGELOG.zh.md", "中文日志"],
  ["CHANGELOG.md", "英文日志"],
  ["capability-list.md", "能力清单"],
  ["related-domains.md", "关联领域"],
  ["package.json", "包元数据"],
  ["SKILL.md", "Skill 规范"],
  ["AGENTS.md", "仓库规范"],
  [".test.", "测试"],
  ["/src/", "源码"],
]);
function commandLabel(command) {
  if (typeof command !== "string") return "其他命令";
  const first = command.replace(/^(?:\/[^ ]+\/)?(?:ba|z)?sh -lc ['"]?/, "");
  // Only whole allowlisted words, never the command line or its arguments.
  const label =
    /^(?:git (?:diff|log|show|status|rev-parse|merge-base|ls-tree|grep)|rg|grep|cat|sed|head|tail|ls|find|node|python3|pnpm|wc|awk)(?=\s|$|['"])/.exec(
      first,
    )?.[0] ?? "其他命令";
  const mentions = [...subjects].filter(([file]) => command.includes(file)).map(([, name]) => name);
  return [label, ...mentions].join(" · ");
}

export function createTrace(start) {
  const events = [{ type: "start", at: 0 }];
  const pending = new Map();
  const streams = new Map();
  let usage,
    incomplete = false;
  function line(raw, at) {
    if (events.length >= 10000) {
      incomplete = true;
      return;
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      incomplete = true;
      return;
    }
    const { type, item } = data ?? {};
    if (type === "turn.completed" && data.usage) {
      const { input_tokens, output_tokens, cached_input_tokens, reasoning_output_tokens } =
        data.usage;
      usage = {
        input: count(input_tokens),
        output: count(output_tokens),
        cached: count(cached_input_tokens),
        reasoning: count(reasoning_output_tokens),
      };
      events.push({ type: "usage", at, ...usage });
    } else if (type === "error" || type === "turn.failed" || item?.type === "error") {
      events.push({ type: "diagnostic", at });
    } else if (item && (type === "item.started" || type === "item.completed")) {
      const label =
        item.type === "command_execution" ? commandLabel(item.command) : toolTypes.get(item.type);
      if (!label || typeof item.id !== "string") return;
      if (type === "item.started") {
        const event = { type: "tool", label, at, ms: null, ok: null };
        events.push(event);
        pending.set(item.id, event);
      } else {
        const event = pending.get(item.id);
        const ok = item.status === "completed" ? true : item.status === "failed" ? false : null;
        if (event) Object.assign(event, { ms: Math.max(0, at - event.at), ok });
        else events.push({ type: "tool", label, at, ms: null, ok });
        pending.delete(item.id);
      }
    }
  }
  // OTLP batches arrive late. Use the CLI's event time, not the HTTP receipt time.
  function batch(packet) {
    for (const resource of packet.resourceLogs)
      for (const scope of resource.scopeLogs)
        for (const record of scope.logRecords) {
          if (events.length >= 10000) {
            incomplete = true;
            return;
          }
          const fields = Object.fromEntries(
            record.attributes.map(({ key, value }) => [key, value.stringValue ?? value.intValue]),
          );
          const elapsed = Date.parse(fields["event.timestamp"]) - start;
          if (!Number.isFinite(elapsed) || elapsed < 0) continue;
          const conversation = fields["conversation.id"];
          if (fields["event.name"] === "codex.api_request") {
            const status = metric(fields["http.response.status_code"]);
            const headersMs = metric(fields.duration_ms);
            const attempt = metric(fields.attempt);
            const event = {
              type: "model",
              at: Math.max(0, elapsed - (headersMs ?? 0)),
              headersMs,
              status,
              retry: attempt === null ? null : attempt > 0,
              ms: null,
            };
            events.push(event);
            streams.delete(conversation);
            if (status >= 200 && status < 300) streams.set(conversation, event);
            else event.ms = headersMs;
          } else if (
            fields["event.name"] === "codex.sse_event" &&
            ["response.completed", "response.failed", "response.incomplete"].includes(
              fields["event.kind"],
            )
          ) {
            const event = streams.get(conversation);
            if (event && event.headersMs !== null && elapsed >= event.at)
              event.ms = elapsed - event.at;
            streams.delete(conversation);
          }
        }
  }
  return {
    line,
    batch,
    markIncomplete() {
      incomplete = true;
    },
    report(elapsed, ok) {
      events.push({ type: "exit", ok, at: elapsed });
      events.sort((left, right) => left.at - right.at);
      return render(events, elapsed, ok, usage, incomplete);
    },
  };
}

const show = (value) => value ?? "未采集";
const duration = (value) => (value == null ? "未采集" : value + " ms");
function describe(event) {
  switch (event.type) {
    case "start":
      return "启动 Codex";
    case "exit":
      return event.ok ? "Codex 完成" : "Codex 失败";
    case "usage":
      return "Token 用量";
    case "diagnostic":
      return "CLI 诊断事件";
    case "tool":
      return event.label + (event.ok === false ? "（失败）" : "");
    case "model":
      return (
        (event.retry ? "重试" : "模型请求") +
        " · HTTP " +
        show(event.status) +
        " · 响应头 " +
        duration(event.headersMs)
      );
  }
}

function render(events, elapsed, ok, usage, incomplete) {
  const models = events.filter((event) => event.type === "model");
  const tools = events.filter((event) => event.type === "tool");
  const retries =
    models.length && models.every((event) => event.retry !== null)
      ? models.filter((event) => event.retry).length
      : null;
  const timed = models.filter((event) => event.ms !== null);
  const modelTime = timed.reduce((total, event) => total + event.ms, 0);
  let toolTime = 0,
    end = 0;
  for (const tool of tools) {
    if (tool.ms === null) continue;
    const finish = tool.at + tool.ms;
    toolTime += Math.max(0, finish - Math.max(tool.at, end));
    end = Math.max(end, finish);
  }
  const summary = [
    "## 正式版 AI 生成耗时",
    "",
    "| 指标 | 观测值 |",
    "| --- | --- |",
    "| Codex " + (ok ? "成功" : "失败") + " | " + duration(elapsed) + " |",
    "| 模型 HTTP 请求 / 其中重试 | " + show(models.length || null) + " / " + show(retries) + " |",
    "| 请求累计用时（含流式接收） | " + duration(timed.length ? modelTime : null) + " |",
    "| 工具调用 / 失败 | " +
      tools.length +
      " / " +
      tools.filter((event) => event.ok === false).length +
      " |",
    "| 工具执行时间（并发去重） | " +
      duration(tools.some((event) => event.ms !== null) ? toolTime : null) +
      " |",
    "| 输入 / 其中缓存 Token | " + show(usage?.input) + " / " + show(usage?.cached) + " |",
    "| 输出 / 其中推理 Token | " + show(usage?.output) + " / " + show(usage?.reasoning) + " |",
    "",
    "仅统计可观测事件。请求与工具可能重叠，未配对的时长不计入累计值。",
    ...(incomplete ||
    timed.length !== models.length ||
    tools.some((event) => event.ms === null) ||
    !models.length ||
    !usage
      ? ["", "部分计时或用量未采集，详见脱敏轨迹。"]
      : []),
    "",
  ].join("\n");
  const timeline = [
    "# AI 执行时间线",
    "",
    "| 距启动 | 事件 | 用时 |",
    "| ---: | --- | ---: |",
    ...events.map(
      (event) =>
        "| " +
        duration(event.at) +
        " | " +
        describe(event) +
        " | " +
        (event.ms === undefined ? "—" : duration(event.ms)) +
        " |",
    ),
    "",
  ].join("\n");
  return { events, summary, timeline };
}
