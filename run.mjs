import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { benchmark } from "./compatibility.mjs";
import { check, createClient, providers, reason, select, validModel } from "./clients.mjs";
import { adapter } from "./adapters.mjs";
import { prompts, surfaces } from "./prompts.mjs";
import { measure, importSessions, verifyReport } from "./discovery.mjs";

const options = {
  live: { type: "boolean" }, providers: { type: "string" }, model: { type: "string" },
  surfaces: { type: "string" }, limit: { type: "string" }, verify: { type: "string" }, file: { type: "string" }
};

async function run(env) {
  const { values: args, positionals } = parseArgs({ options, allowPositionals: true });
  const mode = positionals[0];
  const modes = { plan: [], prompts: [], import: ["file"], verification: ["file","live","verify"], compatibility: ["live", "providers", "model"],
    discovery: ["live", "surfaces", "limit", "verify"] };
  check(positionals.length === 1 && Object.hasOwn(modes, mode) &&
    Object.keys(args).every(k => modes[mode].includes(k)), "invalid_selection");
  if (mode === "plan") return {
    compatibility: { providers, max_requests_per_provider: 11, endpoint: "/v1/chat/completions" },
    discovery: { surfaces, questions_each: prompts.length, sessions: surfaces.length * prompts.length,
      max_extra_requests_per_verified_session: 2 },
    network: "off"
  };
  if (mode === "prompts") return prompts;
  const manifest = {
    protocol_version: 1, suite: mode, started: new Date().toISOString(),
    revision: /^[0-9a-f]{40}$/.test(env.GITHUB_SHA) ? env.GITHUB_SHA : null
  };
  if (mode === "compatibility") {
    check(args.live, "live_flag_required");
    const ids = select(args.providers ?? "ci,openai,openrouter", providers);
    const clients = ids.map(id => createClient(id, args.model ?? "gpt-5.4-mini", env));
    return { ...manifest, ...await benchmark(clients) };
  }
  manifest.prompt_set_sha256 = createHash("sha256").update(JSON.stringify(prompts)).digest("hex");
  if (mode === "import") {
    check(args.file, "invalid_evidence");
    const rows = (await readFile(args.file, "utf8")).trim().split(/\r?\n/).map(line => JSON.parse(line));
    return { ...manifest, results: await importSessions(rows) };
  }
  check(args.live, "live_flag_required");
  let verify;
  if (args.verify !== undefined) {
    const models = args.verify.split(",");
    check(models.every(validModel), "invalid_model");
    check(env.CHEAPER_INFERENCE_API_KEY, "missing_CHEAPER_INFERENCE_API_KEY");
    verify = { models, create: model => createClient("ci", model, env) };
  }
  if (mode === "verification") {
    check(verify && args.file, "invalid_evidence");
    const input = JSON.parse(await readFile(args.file, "utf8"));
    const result = await verifyReport(input, verify, manifest.prompt_set_sha256);
    return { ...manifest, verification_allowlist: verify.models, results: [result] };
  }
  const ids = select(args.surfaces ?? "", surfaces);
  const agents = ids.map(id => adapter(id, env));
  const limit = Number(args.limit ?? 1);
  check(Number.isInteger(limit) && limit >= 1 && limit <= prompts.length, "invalid_limit");
  const results = [];
  for (const agent of agents) results.push(await measure(agent, prompts.slice(0, limit), verify));
  return { ...manifest, verification_allowlist: verify?.models ?? [], results };
}

try {
  const report = await run(process.env);
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} catch (err) {
  process.stderr.write("Benchmark stopped: " + reason(err) + ". See README.md for options.\n");
  process.exitCode = 1;
}
