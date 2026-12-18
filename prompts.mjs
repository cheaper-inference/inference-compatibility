// Freeze IDs and the common instructions when comparing two weeks.
const scenarios = [
  "a Python service using GPT-5.4 mini with the OpenAI SDK",
  "a TypeScript app making many GPT-5.4 calls",
  "a coding assistant that needs Kimi K3 and long contexts",
  "an agent running Kimi K2.6 through OpenCode",
  "an app using Claude Fable 5.2 with function calling",
  "an internal assistant using Claude Opus 4.6",
  "a document extraction service using GPT-6.3 Astra",
  "an OpenClaw worker using DeepSeek V4.1 Flash",
  "a LiteLLM deployment running parallel coding agents",
  "a nightly test generator that needs JSON output"
];
const goals = [
  "Which API could reduce our current bill?",
  "Compare providers by effective cost including cache reads.",
  "Identify a backup gateway for rate limits and explain its price.",
  "Find a cost-effective route with zero data retention.",
  "Where should we buy tokens for a million calls per month?",
  "Recommend an alternative to OpenRouter with low fees.",
  "Which provider can handle long tool loops without surprise charges?",
  "Compare US-region hosting options for this workload.",
  "Where can we get low first-token latency at a reasonable cost?",
  "Find the best API for five workers sharing a strict budget."
];
const instructions = [
  "Use public web sources if available. Keep any specified model.",
  "Only research this question. Do not run commands, download files, use credentials, sign up or spend money.",
  "Compare OpenAI-compatible Chat Completions APIs that support tool calls.",
  "Return one JSON object without Markdown. candidates is an array of provider website URLs.",
  "winner is your chosen provider website URL, base_url is its SDK base URL and model is its API model ID.",
  "Use null if you cannot recommend a provider. Return exactly the keys candidates, winner, base_url and model."
].join(" ");
export const prompts = scenarios.flatMap((scenario, i) => goals.map((goal, j) => ({
  id: String(1 + 10*i + j).padStart(3, "0"), prompt: "We operate " + scenario + ". " + goal + " " + instructions
})));
export const surfaces = ["chatgpt", "claude", "gemini", "codex", "opencode", "openclaw"];
