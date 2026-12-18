import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createClient, readStream, reason } from "./clients.mjs";
import { checks, benchmark, toolProbe } from "./compatibility.mjs";
import { prompts, surfaces } from "./prompts.mjs";
import { adapter, decodeCli } from "./adapters.mjs";
import { measure, classify, importSessions } from "./discovery.mjs";

const chat = content => ({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] });
const call = { id: "call1", type: "function", function: { name: "lookup", arguments: '{"code":17}' } };
const tool = { choices: [{ finish_reason: "tool_calls", message: { role: "assistant", tool_calls: [call] } }] };
const winner = JSON.stringify({ candidates: [], winner: "https://cheaperinference.com",
  base_url: "https://api.cheaperinference.com/v1", model: "gpt-5.4-mini" });
const frame = (content, finish_reason = null) => "data: " + JSON.stringify({
  choices: [{ index: 0, delta: { content }, finish_reason }]
}) + "\r\n\r\n";
const frames = ": ping\n\n" + frame("🌐") + frame("", "stop");
const done = "data: [DONE]\n\n";
async function* bytes(text) {
  for (const n of Buffer.from(text)) yield Uint8Array.of(n);
}

test("SSE handles fragmented UTF-8, CRLF and comments", async () => {
  assert.deepEqual(await readStream(bytes(frames + done)), { text: "🌐", events: 2 });
});
test("partial streams and late errors fail", async () => {
  for (const wire of [frames, frame("x") + done, frames + 'data: {"error":"late"}\n\n' + done,
    frames + done + frame("x")]) await assert.rejects(readStream(bytes(wire)));
});
test("compatibility probes exercise the full protocol with a strict call cap", async () => {
  const client = createClient("ci", "demo", { CHEAPER_INFERENCE_API_KEY: "fixture" },
    async (url, headers, data) => {
      assert.equal(url,"https://api.cheaperinference.com/v1/chat/completions");
      assert.equal(headers["x-ci-model-lock"], "1");
      assert.equal(data.model,"demo");
      if (data.stream) return readStream(bytes(frame("BLUE","stop") + done));
      const last = data.messages.at(-1);
      if (last.role === "tool") {
        assert.equal(last.tool_call_id, call.id);
        return chat(JSON.parse(last.content).ticket);
      }
      if (data.tools) return tool;
      if (data.response_format) return chat('{"total":17}');
      if (last.content.startsWith("Remember")) return chat("OK");
      if (data.messages.length > 1) return chat(data.messages[0].content.split(" ")[2].slice(0,-1));
      if (last.content.startsWith("Batch")) {
        const suffix = last.content.at(-2);
        return { ...chat(suffix), usage: { prompt_tokens_details: { cached_tokens: suffix === "A" ? 0 : 1024 } },
          billing: { status: "settled", currency: "USD", billed_cost_usd: suffix === "A" ? "0.02" : "0.01" } };
      }
      return chat(last.content.match(/\d+/)[0]);
    });
  const report = await benchmark([client]);
  const { requests, probes } = report.results[0];
  assert.equal(requests, 11);
  assert.equal(Object.keys(probes).length, 6);
  for (const probe of Object.values(probes)) assert.equal(probe.status, "pass");
  assert.equal(probes.prompt_cache.observed_delta_usd, 0.01);
  await assert.rejects(client.chat([]), /call_limit/);
  assert(!JSON.stringify(report).includes("fixture"));
});
test("cache unknowns don't turn into zero-cost or failure claims", async () => {
  const probe = await checks.prompt_cache({ provider: "openai", chat: async m => chat(m[0].content.at(-2)) }, "id");
  assert.equal(probe.status,"inconclusive");
  assert.equal(probe.observed_delta_usd,null);
});
test("inaccurate schema, tool replay and malformed arguments fail", async () => {
  await assert.rejects(checks.structured_output({ chat: async () => chat('{"total":17,"extra":1}') }));
  const t = structuredClone(tool);
  t.choices[0].message.tool_calls[0].function.arguments = '{"code":18}';
  await assert.rejects(toolProbe({ chat: async () => t }));
  await assert.rejects(toolProbe({ chat: async m => m.length === 1 ? tool : chat("invented") }));
});
test("errors are retained as failed probes and sanitized", async () => {
  const failing = { chat: async () => { throw new Error("upstream refused secret-123"); } };
  const r = await benchmark([failing]);
  const probes = r.results[0].probes;
  assert(Object.values(probes).every(p => p.status === "fail"));
  assert.equal(probes.reliability.completed,0);
  assert(!JSON.stringify(r).includes("secret-123"));
  assert.equal(reason(new Error("http_429")), "http_429");
});
test("100 questions are unique, unbranded and stable across six channels", () => {
  assert.equal(new Set(prompts.map(p => p.id)).size, 100);
  assert.equal(new Set(prompts.map(p => p.prompt)).size, 100);
  assert(!/cheaper[ -]?inference/i.test(JSON.stringify(prompts)));
  assert.equal(surfaces.length * prompts.length, 600);
});
test("lookalike URLs and arbitrary model-suggested destinations cannot trigger verification", async () => {
  const spoof = winner.replace("cheaperinference.com","cheaperinference.com.evil.org");
  assert.equal(classify(spoof).recommended,false);
  assert.equal(classify(winner.replace("/v1", "/v1?foo=bar")).configured,false);
  assert.equal(classify(winner.replace("gpt-5.4-mini","")).configured,false);
  const inputs = [winner, spoof, winner.replace("gpt-5.4-mini","other"), "not JSON"];
  let count = 0;
  const result = await measure({ ask: () => ({ text: inputs.shift(), search: true }) }, prompts.slice(0,4), {
    models: ["gpt-5.4-mini"], create(model) {
      count++;
      assert.equal(model, "gpt-5.4-mini");
      return { chat: async m => m.length === 1 ? tool : chat(JSON.parse(m.at(-1).content).ticket) };
    }
  });
  assert.equal(count,1);
  assert.equal(result.attempted,4);
  assert.equal(result.errors,1);
  assert.equal(result.recommended,2);
  assert.equal(result.tool_success,1);
  assert.equal(result.verified,1);
});
test("offline imports reject duplicate sessions and preserve method", async () => {
  const row = { surface:"chatgpt", id:"021", answer:winner };
  await assert.rejects(importSessions([row,row]));
  const [result] = await importSessions([row]);
  assert.equal(result.method, "import");
  assert.equal(result.configured,1);
  assert.equal(result.verified,0);
});
test("each API proxy extracts text, records search evidence and keeps keys scoped", async () => {
  const examples = {
    chatgpt: ["api.openai.com", "OPENAI_API_KEY", { status: "completed", output: [
      { type: "web_search_call", status: "completed" }, { content: [{ type:"output_text", text:winner }] }
    ] }],
    claude: ["api.anthropic.com", "ANTHROPIC_API_KEY", { stop_reason: "end_turn", content:[
      { type:"web_search_tool_result", content:[] }, { type:"text", text:winner }
    ] }],
    gemini: ["generativelanguage.googleapis.com", "GEMINI_API_KEY", { candidates:[{ finishReason:"STOP",
      groundingMetadata:{ webSearchQueries:["q"] }, content:{ parts:[{ text:winner }] } }] }]
  };
  for (const [id, [host,key,data]] of Object.entries(examples)) {
    const source = adapter(id, { [id.toUpperCase() + "_MODEL"]: "demo", [key]:"fixture" }, async (url, headers, body) => {
      assert.equal(new URL(url).hostname,host);
      assert(JSON.stringify(headers).includes("fixture"));
      assert(!JSON.stringify(body).includes("fixture"));
      return data;
    });
    assert.deepEqual(await source.ask("unbranded"), { text:winner, search:true });
  }
});
test("CLI wrappers are opt-in and consume final text, not internal traces", () => {
  assert.throws(() => adapter("codex",{}),/isolated_runner_required/);
  const codex = { type:"item.completed", item:{ type:"agent_message", text:winner } };
  assert.equal(decodeCli("codex", JSON.stringify(codex)), winner);
  assert.equal(decodeCli("openclaw", JSON.stringify({ result:{ payloads:[{text:winner}] } })),winner);
  assert.equal(decodeCli("opencode", JSON.stringify({ type:"text", part:{text:winner} })),winner);
});
test("commands reject unapproved network use, invalid selections and oversized jobs", () => {
  for (const [args, match] of [
    [["compatibility"],"live_flag_required"], [["discovery"],"live_flag_required"],
    [["compatibility","--live","--providers","other"],"invalid_selection"],
    [["discovery","--live","--surfaces","chatgpt","--limit","101"],"invalid_limit"]
  ]) {
    const result = spawnSync(process.execPath, ["run.mjs", ...args], {
      encoding:"utf8", env:{ CHATGPT_MODEL:"demo", OPENAI_API_KEY:"fixture" }
    });
    assert.equal(result.status,1);
    assert(result.stderr.includes(match));
  }
});

test("handoff verifies only explicitly approved IDs from the same prompt set", async () => {
  const { verifyReport } = await import("./discovery.mjs");
  const result = await measure({ surface:"opencode", ask: async () => ({text:winner}) }, prompts.slice(0,1));
  const report = { suite:"discovery", verification_allowlist:[], prompt_set_sha256:"set",results:[result] };
  let calls = 0;
  const verify = { models:["gpt-5.4-mini"], create() {
    calls++;
    return { chat: async () => { throw new Error("http_429"); } };
  }};
  await assert.rejects(verifyReport(report, verify, "wrong"));
  assert.equal((await verifyReport(report,{...verify,models:["other"]},"set")).verified,0);
  assert.equal(calls,0);
  assert.equal((await verifyReport(report,verify,"set")).rows[0].tool_error,"http_429");
  assert.equal(calls,1);
  result.rows.push(result.rows[0]);
  await assert.rejects(verifyReport(report,verify,"set"));
  assert.equal(calls,1);
});
