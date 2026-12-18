// Restrict every provider credential to one preconfigured HTTPS origin.
const definitions = {
  ci: ["https://api.cheaperinference.com/v1", "CHEAPER_INFERENCE_API_KEY"],
  openai: ["https://api.openai.com/v1", "OPENAI_API_KEY"],
  openrouter: ["https://openrouter.ai/api/v1", "OPENROUTER_API_KEY"]
};
export const providers = Object.keys(definitions);
export function check(value, reason = "invalid_response") {
  if (!value) throw new Error(reason);
}
export function validModel(model) {
  return typeof model === "string" && /^[a-zA-Z0-9._-]{1,80}$/.test(model);
}
export function select(value, allowed) {
  const ids = value.split(",");
  check(ids.every(id => allowed.includes(id)) && new Set(ids).size === ids.length, "invalid_selection");
  return ids;
}
export async function post(url, headers, data, stream = false) {
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(90_000),
    headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data)
  });
  if (!response.ok) throw new Error("http_" + response.status);
  if (stream) {
    check(/^text\/event-stream\b/i.test(response.headers.get("content-type") || ""), "expected_sse");
    return readStream(response.body);
  }
  return response.json();
}
export function createClient(provider, model, env, send = post) {
  check(providers.includes(provider) && validModel(model), "invalid_provider_or_model");
  const [base, key] = definitions[provider];
  check(env[key], "missing_" + key);
  const headers = { authorization: "Bearer " + env[key] };
  if (provider === "ci") {
    headers["x-ci-model-lock"] = "1";
    headers["x-ci-techniques"] = "off";
  }
  const id = provider === "openrouter" ? "openai/" + model : model;
  let calls = 0;
  return {
    provider, model: id,
    get calls() { return calls; },
    async chat(messages, options = {}) {
      check(calls < 11, "call_limit");
      calls++;
      return send(base + "/chat/completions", headers, {
        model: id, messages, max_completion_tokens: 512, ...options
      }, options.stream);
    }
  };
}

// Parse SSE incrementally. A truncated stream or a late error fails even after valid tokens.
export async function readStream(body) {
  let buffer = "", text = "", done = false, stopped = false, events = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  function event(block) {
    const lines = block.split(/\r?\n/).filter(line => line.startsWith("data:"));
    if (!lines.length) return;
    check(!done, "event_after_done");
    const data = lines.map(line => line.slice(5).trimStart()).join("\n");
    if (data === "[DONE]") { done = true; return; }
    const frame = JSON.parse(data);
    check(!frame.error && Array.isArray(frame.choices), "invalid_sse");
    events++;
    const choice = frame.choices[0];
    if (!choice) return;
    check(!stopped && choice.index === 0 && typeof choice.delta === "object", "invalid_delta");
    text += choice.delta?.content ?? "";
    if (choice.finish_reason != null) {
      check(choice.finish_reason === "stop", "unexpected_finish");
      stopped = true;
    }
  }
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop();
    blocks.forEach(event);
    check(buffer.length < 1_000_000, "oversized_event");
  }
  event(buffer + decoder.decode());
  check(done && stopped && text.trim().length, "truncated_stream");
  return { text, events };
}
export function reason(error) {
  // Never echo upstream messages, tool arguments, credentials or prompt text in reports.
  const code = error?.message ?? "";
  if (/^(?:http_\d{3}|invalid_response|expected_sse|invalid_sse|invalid_delta|event_after_done|unexpected_finish|truncated_stream|oversized_event|call_limit|missing_[A-Z_]+|cli_failed|invalid_answer|invalid_model|invalid_selection|invalid_limit|live_flag_required|isolated_runner_required|invalid_evidence|no_modes_selected)$/.test(code)) return code;
  if (error?.name === "TimeoutError") return "timeout";
  if (error instanceof SyntaxError) return "invalid_json";
  return "execution_error";
}
