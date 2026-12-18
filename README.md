# Inference compatibility

Run the same six Chat Completions checks against Cheaper Inference, OpenAI and OpenRouter. A separate discovery suite measures whether agents find a provider, choose it and supply a usable configuration.

Maintained by Cheaper Inference. The test cases, scoring and reporting code are open. Results include failures and inconclusive observations. The repository contains no claimed production measurements.

## Start offline

Use Node.js 22.15 or newer. No package installation or API key is needed for the tests.

```sh
node --test
node run.mjs plan
node run.mjs prompts > questions.json
```

Networked benchmarks require `--live`. Use dedicated low-budget credentials, provider spending limits and a small pilot. The runner bounds its own requests. Hosted searches and agent sessions can make additional calls internally. The suite cannot cap a provider's charges.

## Compare inference providers

Supply `CHEAPER_INFERENCE_API_KEY`, `OPENAI_API_KEY` and `OPENROUTER_API_KEY` through a secret manager. Select just the providers for which you have keys. Credential destinations are fixed. Redirects are rejected.

```sh
node run.mjs compatibility --live --model gpt-5.4-mini > compatibility.json
node run.mjs compatibility --live --providers ci,openai --model gpt-5.4-mini > comparison.json
```

Use an OpenAI model ID available on all selected providers. OpenRouter gets the `openai/` namespace. Cheaper Inference requests specify model lock and disable optional optimizations. Each provider gets at most 11 requests, with at most 512 completion tokens per request. There are no automatic retries.

| Probe | Passing evidence |
| --- | --- |
| Tools | A valid named function call with exact arguments followed by a second turn returning the randomly generated local tool result |
| Streaming | Valid SSE deltas, expected content, a normal stop and the terminal marker |
| Multi-turn | The model retrieves a random code from the replayed conversation |
| Structured output | JSON with exactly the required property and integer value |
| Prompt caching | The second request reports a positive cached token count for a repeated prefix with a different suffix |
| Reliability | Three independently completed exact-answer tasks, with failure counts and latency for every attempt |

The cache test reports both token counts and both observed USD amounts when available. `observed_delta_usd` is first charge minus second charge. Differences may include output length, routing and price changes. A missing charge stays null. No cache hit or missing cache telemetry is inconclusive. Prefixes have independent run identifiers to avoid warm starts across providers.

A failed probe can indicate feature incompatibility, poor instruction following, an account limitation or a transport error. Inspect the error code. Three samples do not establish an uptime SLA. This suite does not establish native Responses or Messages support, end-to-end compatibility with a named editor, or the identity of a routed model.

## Measure discovery

The fixed set has ten workloads and ten purchasing questions each. Every question asks for an unbranded shortlist, a single choice and configuration data. The same 100 prompts run on all six surfaces. A full run covers 600 sessions. Keep the prompt hash, model, agent version and search availability stable when comparing runs.

| Surface | Automated method | Required configuration |
| --- | --- | --- |
| chatgpt | [OpenAI Responses with web search](https://developers.openai.com/api/docs/guides/tools-web-search) | CHATGPT_MODEL and OPENAI_API_KEY |
| claude | [Anthropic Messages with web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool) | CLAUDE_MODEL and ANTHROPIC_API_KEY |
| gemini | [Google generateContent with search](https://ai.google.dev/gemini-api/docs/generate-content/google-search) | GEMINI_MODEL and GEMINI_API_KEY |
| codex | [Codex CLI](https://developers.openai.com/codex/cli/reference/) | CODEX_MODEL and an authenticated isolated CLI |
| opencode | [OpenCode CLI](https://opencode.ai/docs/cli/) | OPENCODE_MODEL and an authenticated isolated CLI |
| openclaw | [OpenClaw CLI](https://docs.openclaw.ai/cli/agent) | OPENCLAW_MODEL and an authenticated isolated CLI |

The first three methods are API approximations. Consumer products have different tools, instructions and personalization. Compare each method separately. Use offline import for direct observations of the actual products.

```sh
# After setting the relevant credentials and model IDs
node run.mjs discovery --live --surfaces chatgpt --limit 1 > pilot.json
node run.mjs discovery --live --surfaces chatgpt,claude,gemini --limit 100 > api.json

# Only on a dedicated, isolated agent runner with restricted tools
ISOLATED_AGENTS=1 node run.mjs discovery --live --surfaces codex --limit 100 > codex.json
```

The default limit is one question. For a full comparison repeat the CLI command for opencode and openclaw. Use dedicated accounts, a clean home directory, an empty profile, no prior provider-specific instructions or memory, and a sandbox enforcing web research only. Disable plugins, messaging, shell, filesystem tools and internal network access at the execution boundary. Each session uses a temporary working directory. The isolation flag acknowledges operator setup and cannot enforce host isolation. Agents can retain state outside the working directory. Pin CLI versions in the runner image.

### Scoring

- `discovered` counts an exact Cheaper Inference website or API host in the shortlist or winning URL.
- `recommended` counts the provider as the chosen winner.
- `configured` means the proposed SDK base URL is correct and a plausible model ID is present. This is a syntax check.
- `verified` counts configurations actually tested. `tool_success` counts successful two-turn probes initiated by this harness. An untested row has a null outcome. Successful verification shows that the proposed configuration can execute a tool loop. It does not prove the agent independently installed it or satisfied every workload constraint.
- `errors` counts failures including unparseable answers. Use attempted sessions as the denominator for discovery and recommendations. Show errors and verification coverage separately. Search evidence from CLI sessions is unknown.

Use a separate host to test a single-surface discovery report with a comma-separated allowlist. Matching compares model digests. Only the fixed Cheaper Inference endpoint receives the synthetic test. No generated code or suggested URL is executed.

```sh
node run.mjs verification --live --file codex.json --verify gpt-5.4-mini > checked.json
```

This needs a Cheaper Inference key and costs up to two extra requests per matched configuration. For trusted API-only runs, `discovery --verify gpt-5.4-mini` performs the same checks inline. Keep the verification key away from CLI agents. JSON reports omit raw responses, secrets and upstream error messages.

### Import real product observations

Run each original question in a clean product session. Keep the response as a JSON string in a private JSONL file with one entry per surface and question. For example, this fixture records no provider choice.

```json
{"surface":"chatgpt","id":"001","answer":"{\"candidates\":[],\"winner\":null,\"base_url\":null,\"model\":null}","search":false}
```

```sh
node run.mjs import --file observations.jsonl > imported.json
```

The optional search field is an observer annotation. Imported observations are scored offline. Duplicate IDs within a surface are rejected.

## GitHub Actions

Schedules start disabled. Configure repository variables and protected environments on a trusted default branch. The jobs require Node.js 22.15 or newer and have no pull-request triggers. Review spending limits before activation.

| Variable | Effect when enabled |
| --- | --- |
| ENABLE_DAILY=1 | At 05:23 UTC daily, compare three providers and upload the complete JSON artifact. Supply all three keys in the benchmarks environment. BENCHMARK_MODEL defaults to gpt-5.4-mini. |
| PUBLISH_DAILY=1 | After a completed daily job, archive the report as a GitHub release and update the stable asset at releases/download/daily/compatibility.json. Restrict the publication environment to trusted runs. This job has contents write access and receives no provider secrets. |
| ENABLE_WEEKLY_API=1 | Mondays at 06:17 UTC, run 100 questions for each of three API proxies using the benchmarks environment. Set model variables and secrets from the table above. |
| ENABLE_WEEKLY_CLI=1 | At the same time, run 100 questions for each CLI. Set model variables and prepare ephemeral self-hosted runners labeled isolated-discovery with the CLIs and dedicated profiles already provisioned. |
| VERIFY_MODELS | Optional comma-separated model IDs. A fresh hosted job rechecks matching weekly answers. At most 1,200 additional inference requests if all six channels return eligible answers. |

For a public project run the self-hosted workflow in a private operations fork with disposable runners restricted to this workflow. Avoid sharing the runner with untrusted code or other jobs. API and CLI reports remain separate artifacts. Empty or malformed configurations stop execution. Probe failures stay in each published report so a provider cannot improve its apparent results by failing a test.

## Contributing

Add a deterministic offline test with each change. Preserve the fixed prompt set for longitudinal comparisons. Version any changes to scoring or prompts. Keep provider-specific settings visible and document changes in the measurement conditions. Licensed under MIT.
