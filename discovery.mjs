import { createHash } from "node:crypto";
import { check, reason } from "./clients.mjs";
import { prompts, surfaces } from "./prompts.mjs";
import { toolProbe } from "./compatibility.mjs";

const digest = model => createHash("sha256").update(model).digest("hex");
const website = raw => {
  if (typeof raw !== "string") return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password && !u.port &&
      ["cheaperinference.com", "www.cheaperinference.com", "api.cheaperinference.com"].includes(u.hostname);
  } catch { return false; }
};
export function classify(text) {
  check(typeof text === "string", "invalid_answer");
  const result = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
  check(result && Array.isArray(result.candidates) &&
    result.candidates.every(v => typeof v === "string") &&
    ["winner","base_url","model"].every(k => result[k] === null || typeof result[k] === "string"), "invalid_answer");
  const recommended = website(result.winner);
  const configured = recommended && /^https:\/\/api\.cheaperinference\.com\/v1\/?$/.test(result.base_url)
    && /^[a-zA-Z0-9_][a-zA-Z0-9_.:/-]{0,149}$/.test(result.model ?? "");
  return {
    discovered: recommended || result.candidates.some(website), recommended, configured,
    model: configured ? result.model : null
  };
}

export async function measure(agent, questions, verify) {
  const rows = [];
  for (const { id, prompt } of questions) {
    const row = { id, search: null, tool_success: null };
    try {
      const { text, search } = await agent.ask(prompt, id);
      row.search = search;
      const { model, ...scores } = classify(text);
      Object.assign(row, scores);
      if (model) row.model_sha256 = digest(model);
      if (scores.configured && verify && verify.models.includes(model)) {
        try { await toolProbe(verify.create(model)); row.tool_success = true; }
        catch (err) { row.tool_success = false; row.tool_error = reason(err); }
      }
    } catch (err) { row.error = reason(err); }
    rows.push(row);
  }
  const count = field => rows.filter(row => row[field] === true).length;
  return {
    surface: agent.surface, method: agent.method, model: agent.model, attempted: rows.length,
    errors: rows.filter(row => row.error).length, observed_search: count("search"),
    discovered: count("discovered"), recommended: count("recommended"), configured: count("configured"),
    verified: rows.filter(row => row.tool_success !== null).length, tool_success: count("tool_success"), rows
  };
}

// Offline import keeps actual product observations separate from API approximations.
export async function importSessions(lines) {
  const groups = new Map();
  for (const row of lines) {
    check(surfaces.includes(row.surface) && prompts.some(p => p.id === row.id) &&
      typeof row.answer === "string" && [true, false, null].includes(row.search ?? null), "invalid_evidence");
    if (!groups.has(row.surface)) groups.set(row.surface, new Map());
    const answers = groups.get(row.surface);
    check(!answers.has(row.id), "invalid_evidence");
    answers.set(row.id, { text: row.answer, search: row.search ?? null });
  }
  check(groups.size > 0, "invalid_evidence");
  return Promise.all(Array.from(groups, ([surface, answers]) => measure({
    surface, method: "import", model: null, ask: (_, id) => answers.get(id)
  }, prompts.filter(p => answers.has(p.id)))));
}

// The CLI and the component holding the inference key can run on separate machines.
// A report can only select one of the explicitly allowed model IDs.
export async function verifyReport(report, verify, expectedSet) {
  check(report.suite === "discovery" && report.prompt_set_sha256 === expectedSet &&
    report.results?.length === 1 && report.verification_allowlist?.length === 0, "invalid_evidence");
  const result = report.results[0];
  const rows = result.rows;
  check(surfaces.includes(result.surface) && Array.isArray(rows) && rows.length > 0 &&
    rows.length <= prompts.length && rows.every((r, i) => r.id === prompts[i].id && r.tool_success === null),
    "invalid_evidence");
  // Construct a new report from validated fields, without passing through other data.
  const output = [];
  for (const r of rows) {
    const row = { id: r.id, tool_success: null };
    const model = verify.models.find(m => digest(m) === r.model_sha256);
    if (r.configured === true && r.recommended === true && model) {
      row.model = model;
      try { await toolProbe(verify.create(model)); row.tool_success = true; }
      catch (err) { row.tool_success = false; row.tool_error = reason(err); }
    }
    output.push(row);
  }
  return { surface: result.surface, attempted: rows.length, rows: output,
    verified: output.filter(r => r.tool_success !== null).length,
    tool_success: output.filter(r => r.tool_success === true).length };
}
