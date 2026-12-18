import { check, reason } from "./clients.mjs";
import { randomUUID } from "node:crypto";

const user = content => ({ role: "user", content });
function answer(result) {
  const c = result?.choices?.[0];
  check(c?.finish_reason === "stop" && c.message?.role === "assistant" &&
    typeof c.message.content === "string" && c.message.content.trim());
  return c.message.content.trim();
}
const object = (key, type) => ({
  type: "object", properties: { [key]: { type } }, required: [key], additionalProperties: false
});
function exact(text, key, value) {
  const obj = JSON.parse(text);
  check(obj && Object.keys(obj).length === 1 && obj[key] === value);
}

export async function toolProbe({ chat }) {
  const messages = [user("Call lookup with code 17. Return only the ticket value from the tool result.")];
  const tools = [{ type: "function", function: {
    name: "lookup", description: "Look up a synthetic ticket", parameters: object("code", "integer"), strict: true
  } }];
  const res = await chat(messages, { tools, tool_choice: { type: "function", function: { name: "lookup" } } });
  const choice = res?.choices?.[0];
  const call = choice?.message?.tool_calls?.[0];
  check(choice?.finish_reason === "tool_calls" && choice.message.role === "assistant" &&
    choice.message.tool_calls.length === 1 && call?.type === "function" && typeof call.id === "string" &&
    call.id.length && call.function?.name === "lookup");
  exact(call.function.arguments, "code", 17);
  // Local, deterministic operation shape with an unpredictable answer. Never execute model code.
  const ticket = randomUUID().slice(0, 8);
  messages.push(choice.message, { role: "tool", tool_call_id: call.id, content: JSON.stringify({ ticket }) });
  check(answer(await chat(messages, { tools, tool_choice: "none" })) === ticket);
  return { tool: "lookup", turns: 2 };
}

function cached(res) {
  const n = res?.usage?.prompt_tokens_details?.cached_tokens;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function charge(res, provider) {
  const billing = res?.billing ?? res?.cheaper_inference?.billing;
  const n = provider === "openrouter" ? res?.usage?.cost :
    (billing?.currency === "USD" && ["settled", "cached"].includes(billing.status) ? billing.billed_cost_usd : null);
  return n != null && /^\d+(\.\d+)?$/.test(String(n)) && Number.isFinite(Number(n)) ? Number(n) : null;
}

export const checks = {
  tools: toolProbe,
  async streaming({ chat }) {
    const { text, events } = await chat([user("Return only the word BLUE.")], { stream: true });
    check(text.trim() === "BLUE");
    return { events };
  },
  async multi_turn({ chat }) {
    const token = randomUUID().slice(0, 8);
    const messages = [user("Remember code " + token + ". Reply only OK.")];
    const first = answer(await chat(messages));
    check(first === "OK");
    messages.push({ role: "assistant", content: first }, user("Return only the code I asked you to remember."));
    check(answer(await chat(messages)) === token);
    return { turns: 2, state: "client_replay" };
  },
  async structured_output({ chat }) {
    const res = await chat([user("Return the integer 17 as the sole property total in a JSON object.")], {
      response_format: { type: "json_schema", json_schema: { name: "result", strict: true, schema: object("total", "integer") } }
    });
    exact(answer(res), "total", 17);
  },
  async prompt_cache({ chat, provider }, runId) {
    const prefix = "Batch " + runId + ". Reference data:\n" + "alpha beta gamma delta epsilon zeta\n".repeat(310);
    const [first, second] = await (async () => {
      const data = [];
      for (const suffix of ["A", "B"]) {
        const result = await chat([user(prefix + "Return only the letter " + suffix + ".")]);
        check(answer(result) === suffix);
        data.push(result);
      }
      return data;
    })();
    const cold = charge(first, provider), warm = charge(second, provider);
    const coldHits = cached(first), warmHits = cached(second);
    return {
      status: warmHits > 0 ? "pass" : "inconclusive",
      cached_tokens: [coldHits, warmHits], billed_usd: [cold, warm],
      observed_delta_usd: cold == null || warm == null ? null : Number((cold - warm).toFixed(9))
    };
  },
  async reliability({ chat }) {
    const samples = [];
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      let error = null;
      try { check(answer(await chat([user("Reply with only the integer " + (17+i))])) === String(17+i)); }
      catch (e) { error = reason(e); }
      samples.push({ ms: Math.round(performance.now() - start), error });
    }
    const completed = samples.filter(s => s.error === null).length;
    return { status: completed === 3 ? "pass" : "fail", completed, attempts: 3, samples };
  }
};

export async function benchmark(clients, runId = randomUUID()) {
  const results = [];
  for (const client of clients) {
    const probes = {};
    for (const [name, probe] of Object.entries(checks)) {
      const t = performance.now();
      try { probes[name] = { status: "pass", ...await probe(client, runId + "-" + client.provider) }; }
      catch (err) { probes[name] = { status: "fail", error: reason(err) }; }
      probes[name].elapsed_ms = Math.round(performance.now() - t);
    }
    results.push({ provider: client.provider, model: client.model, requests: client.calls, probes });
  }
  return { run_id: runId, protocol: "openai-chat-completions-v1", results };
}
