import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { publicContext } from "./release-trace-details.mjs";
import { createTrace } from "./release-ai-trace.mjs";

const warn = () => console.warn("::warning::部分 AI 轨迹未能记录，不影响发版校验。");

// The pinned CLI exports batched OTLP/JSON locally. Keep the model connection
// untouched. Accept no remote connections and never log a payload or an error.
async function listen(consume) {
  const path = "/" + randomUUID();
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== path) {
      response.writeHead(404).end();
      return;
    }
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) throw new Error();
        chunks.push(chunk);
      }
      consume(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    } catch {
      warn();
    }
    response.setHeader("content-type", "application/json");
    response.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.on("error", warn);
  server.unref();
  return {
    endpoint: "http://127.0.0.1:" + server.address().port + path,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

function save({ events, summary, timeline }, env) {
  try {
    const dir = mkdtempSync(join(env.RUNNER_TEMP, "release-ai-trace-"));
    writeFileSync(join(dir, "summary.md"), summary);
    writeFileSync(join(dir, "timeline.md"), timeline);
    writeFileSync(
      join(dir, "events.jsonl"),
      events.map((event) => JSON.stringify(event)).join("\n") + "\n",
    );
    appendFileSync(env.GITHUB_OUTPUT, "trace_dir=" + dir + "\n");
  } catch {
    warn();
  }
  try {
    appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
  } catch {
    warn();
  }
}

export async function runTracedCodex(args, prompt, env = process.env, executable = "codex") {
  let trace, collector;
  const options = ["--json"];
  try {
    collector = await listen((packet) => trace.batch(packet));
    options.push(
      "-c",
      'otel.exporter={otlp-http={endpoint="' + collector.endpoint + '",protocol="json"}}',
      "-c",
      "otel.log_user_prompt=false",
      "-c",
      "otel.log_agent_responses=false",
    );
  } catch {
    warn();
  }
  const childEnv = { ...env };
  // Keep the local collector off any configured outbound proxy.
  for (const name of ["NO_PROXY", "no_proxy"]) {
    childEnv[name] = [env[name] ?? env.NO_PROXY ?? env.no_proxy, "127.0.0.1"]
      .filter(Boolean)
      .join(",");
  }
  for (const key of [
    "GITHUB_STEP_SUMMARY",
    "GITHUB_OUTPUT",
    "GITHUB_ENV",
    "GITHUB_PATH",
    "GITHUB_STATE",
  ])
    delete childEnv[key];
  try {
    const context = publicContext(prompt, env);
    trace = createTrace(Date.now(), context);
  } catch {
    warn();
    trace = createTrace(Date.now());
    trace.markIncomplete();
  }
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  let success = false;
  let failure;
  try {
    const child = spawn(executable, [...args.slice(0, -1), ...options, args.at(-1)], {
      env: childEnv,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const closed = once(child, "close");
    child.stdout.setEncoding("utf8");
    let pending = "",
      skip = false;
    child.stdout.on("error", () => trace.markIncomplete());
    child.stdout.on("data", (chunk) => {
      // Drain oversized lines as well, so tracing cannot block the generator.
      const parts = chunk.split("\n");
      for (const [index, part] of parts.entries()) {
        if (pending.length + part.length > 1024 * 1024) {
          trace.markIncomplete();
          skip = true;
        }
        if (!skip) pending += part;
        if (index < parts.length - 1) {
          if (!skip && pending) {
            try {
              trace.line(pending, elapsed());
            } catch {
              trace.markIncomplete();
            }
          }
          pending = "";
          skip = false;
        }
      }
    });
    let inputFailed = false;
    child.stdin.on("error", () => {
      inputFailed = true;
    });
    child.stdin.end(prompt);
    const [code, signal] = await closed;
    if (pending) trace.markIncomplete();
    success = code === 0 && !inputFailed;
    if (!success) failure = signal ?? code;
  } catch {
    // The original spawn error can include the provider URL and all arguments.
    throw new Error("Could not run Codex");
  } finally {
    try {
      collector?.close();
      save(trace.report(elapsed(), success), env);
    } catch {
      warn();
    }
  }
  if (!success) throw new Error("Codex generation failed (" + failure + ")");
}
