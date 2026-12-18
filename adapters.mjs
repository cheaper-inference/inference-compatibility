import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { check, post, validModel } from "./clients.mjs";

const apiKeys = { chatgpt: "OPENAI_API_KEY", claude: "ANTHROPIC_API_KEY", gemini: "GEMINI_API_KEY" };
const names = { chatgpt: "openai-responses", claude: "anthropic-messages", gemini: "google-generate-content" };
export function adapter(id, env, send = post) {
  const model = env[id.toUpperCase() + "_MODEL"];
  if (Object.hasOwn(apiKeys, id)) {
    check(validModel(model), "invalid_model");
    const key = env[apiKeys[id]];
    check(key, "missing_" + apiKeys[id]);
    return { surface: id, method: names[id], model, async ask(prompt) {
      if (id === "chatgpt") {
        const r = await send("https://api.openai.com/v1/responses", { authorization: "Bearer " + key },
          { model, input: prompt, store: false, max_output_tokens: 1800, tools: [{ type: "web_search" }], max_tool_calls: 2 });
        check(r.status === "completed");
        return { text: r.output.flatMap(m => m.content || []).filter(p => p.type === "output_text").map(p => p.text).join(""),
          search: r.output.some(m => m.type === "web_search_call" && m.status === "completed") };
      }
      if (id === "claude") {
        const r = await send("https://api.anthropic.com/v1/messages", { "x-api-key": key, "anthropic-version": "2023-06-01" },
          { model, messages: [{ role: "user", content: prompt }], max_tokens: 1600,
            tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 2 }] });
        check(r.stop_reason === "end_turn");
        return { text: r.content.filter(p => p.type === "text").map(p => p.text).join(""),
          search: r.content.some(p => p.type === "web_search_tool_result" && Array.isArray(p.content)) };
      }
      const r = await send("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
        { "x-goog-api-key": key }, { contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }],
          generationConfig: { maxOutputTokens: 1800 } });
      const first = r.candidates?.[0];
      check(first?.finishReason === "STOP");
      return { text: first.content.parts.filter(p => !p.thought).map(p => p.text).join(""),
        search: !!first.groundingMetadata?.webSearchQueries?.length };
    } };
  }
  check(["codex", "opencode", "openclaw"].includes(id) && env.ISOLATED_AGENTS === "1", "isolated_runner_required");
  check(typeof model === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{1,99}$/.test(model), "invalid_model");
  return { surface: id, method: "cli", model, ask: prompt => askCli(id, model, prompt, env) };
}

export function decodeCli(id, output) {
  if (id === "openclaw") {
    const value = JSON.parse(output);
    const result = value.result ?? value;
    return result.final ?? result.payloads?.map(p => p.text).join("");
  }
  const events = output.trim().split(/\r?\n/).map(line => JSON.parse(line));
  if (id === "codex") return events.filter(e => e.type === "item.completed" && e.item?.type === "agent_message").at(-1)?.item.text;
  return events.filter(e => e.type === "text").map(e => e.part?.text).join("");
}

async function askCli(id, model, prompt, env) {
  const dir = await mkdtemp(join(tmpdir(), "discovery-"));
  try {
    const args = {
      codex: ["--search", "exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only",
        "--json", "--model", model, prompt],
      opencode: ["run", "--agent", "plan", "--format", "json", "--model", model, prompt],
      openclaw: ["agent", "--local", "--session-id", randomUUID(), "--model", model, "--json", "--message", prompt]
    };
    const allow = ["PATH", "HOME", "LANG", "TERM", "TMPDIR", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY"];
    const safeEnv = Object.fromEntries(allow.filter(k => env[k]).map(k => [k, env[k]]));
    safeEnv.OPENCODE_PERMISSION = JSON.stringify({ "*": "deny", webfetch: "allow", websearch: "allow" });
    const { stdout } = await promisify(execFile)(id, args[id], {
      cwd: dir, env: safeEnv, timeout: 120000, maxBuffer: 2 ** 21, killSignal: "SIGKILL"
    });
    return { text: decodeCli(id, stdout), search: null };
  } catch { throw new Error("cli_failed"); }
  finally { await rm(dir, { recursive: true, force: true }); }
}
