/**
 * Reasoning effort support for the OpenCode bridge.
 *
 * OpenCode selects a reasoning variant with the `#variant` suffix on `-m`:
 *
 *     opencode run -m provider/model#high
 *
 * Which levels a model accepts is *declared by OpenCode itself* in its model
 * catalogue (`~/.cache/opencode/models.json`): every model carries
 * `reasoning: true|false` and a `reasoning_options` list whose `effort` entries
 * name the exact variants. That metadata is authoritative, so it is read first;
 * the name-based guess below is only a fallback for a model the catalogue does
 * not describe (or before the catalogue has been written).
 *
 * A model whose options are `toggle` (on/off) or `budget_tokens` has no effort
 * ladder, so it advertises none — the CLI then uses the model's own default.
 *
 * @module dsh-connect-opencode/efforts
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Every variant name OpenCode accepts, weakest to strongest. */
export const VARIANT_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** The subset offered when a model's reasoning ability is unknown. */
const SAFE_LEVELS = ["low", "medium", "high"];

/** Families that never reason, used only when the catalogue is silent. */
const NO_REASONING = [
	/embed/i, /rerank/i, /whisper/i, /tts/i, /audio/i, /image/i, /vision-only/i,
	/gpt-3\.5/i, /llama-?2/i, /mixtral-8x7b/i, /gemma-2-9b/i
];

/** Families that expose a reasoning level, used only as a fallback. */
const REASONING_FAMILIES = [
	/\bo[1-9]\b/i, /\bo[1-9]-/i, /gpt-5/i, /gpt-6/i, /codex/i,
	/claude-(sonnet|opus|haiku)-(3[.-]7|4|5|6|7)/i, /claude-fable/i,
	/gemini-(2\.5|3|4|5|6)/i, /gemini-[2-9]-/i,
	/deepseek-(r1|reasoner|v4)/i,
	/glm-(4\.[5-9]|5|6)/i, /qwen-?3/i, /kimi-k[2-9]/i, /grok-[3-9]/i,
	/magistral/i, /minimax-m[2-9]/i, /seed-(oss|1\.[6-9])/i, /step-[3-9]/i
];

/** The catalogue OpenCode writes after it refreshes its provider list. */
export function cataloguePath() {
	const cacheHome = process.env.XDG_CACHE_HOME;
	return cacheHome && cacheHome.trim().length > 0
		? join(cacheHome, "opencode", "models.json")
		: join(homedir(), ".cache", "opencode", "models.json");
}

/**
 * Read the reasoning options OpenCode declares for one model.
 *
 * @param {string} provider the OpenCode provider id (e.g. `opencode`, `github-copilot`)
 * @param {string} modelId the bare model id (no provider prefix)
 * @param {object} [options]
 * @param {string} [options.file] catalogue path, for tests
 * @returns {{found: boolean, reasoning: boolean, levels: string[]}}
 */
export function declaredOptions(provider, modelId, { file } = {}) {
	let catalogue;
	try {
		catalogue = JSON.parse(readFileSync(file ?? cataloguePath(), "utf8"));
	} catch {
		return { found: false, reasoning: false, levels: [] };
	}
	const entry = catalogue?.[provider]?.models?.[modelId];
	if (entry === undefined || entry === null) return { found: false, reasoning: false, levels: [] };
	const reasoning = entry.reasoning === true;
	if (!reasoning) return { found: true, reasoning: false, levels: [] };
	const options = Array.isArray(entry.reasoning_options) ? entry.reasoning_options : [];
	const levels = [];
	for (const option of options) {
		if (option === null || typeof option !== "object") continue;
		if (option.type !== "effort") continue;
		const values = Array.isArray(option.values) ? option.values : [];
		for (const value of values) {
			if (typeof value === "string" && VARIANT_LEVELS.includes(value) && !levels.includes(value)) levels.push(value);
		}
	}
	// Keep the canonical order, weakest to strongest.
	levels.sort((a, b) => VARIANT_LEVELS.indexOf(a) - VARIANT_LEVELS.indexOf(b));
	return { found: true, reasoning: true, levels };
}

/** Whether a model name looks like it supports reasoning (fallback only). */
export function supportsReasoning(modelName) {
	const name = String(modelName ?? "");
	if (name.length === 0) return false;
	for (const pattern of NO_REASONING) if (pattern.test(name)) return false;
	for (const pattern of REASONING_FAMILIES) if (pattern.test(name)) return true;
	return false;
}

/**
 * The effort map to hand to DSH: `{ low: "low", medium: "medium", … }`.
 *
 * An empty object means "offer no effort UI", which the adapter turns into
 * `reasoning: false`.
 *
 * @param {string} modelName the bare model id (no provider prefix)
 * @param {string} [provider] the OpenCode provider id
 * @param {object} [options]
 * @param {string} [options.file] catalogue path, for tests
 * @returns {Record<string, string>}
 */
export function effortsFor(modelName, provider, options = {}) {
	const name = String(modelName ?? "");
	if (name.length === 0) return {};
	// A model that already carries a variant keeps its own choice.
	if (name.includes("#")) return {};

	// 1) What OpenCode itself declares wins.
	const declared = declaredOptions(provider ?? "", name, options);
	if (declared.found) {
		if (!declared.reasoning) return {};
		// Reasoning but no effort ladder (toggle / budget_tokens): offer none.
		if (declared.levels.length === 0) return {};
		return Object.fromEntries(declared.levels.map((level) => [level, level]));
	}

	// 2) Fallback: infer from the name.
	if (!supportsReasoning(name)) return {};
	return Object.fromEntries(SAFE_LEVELS.map((level) => [level, level]));
}

/**
 * Translate a DSH reasoning effort id into an OpenCode variant.
 *
 * @param {string | undefined} effort
 * @param {Record<string, string>} efforts the model's advertised map
 * @returns {string} the variant to append, or "" for none
 */
export function variantFor(effort, efforts) {
	const requested = typeof effort === "string" ? effort.trim().toLowerCase() : "";
	if (requested.length === 0) return "";
	if (requested === "off" || requested === "none" || requested === "disabled") return "";
	const declared = efforts ?? {};
	if (typeof declared[requested] === "string") return declared[requested];
	const order = VARIANT_LEVELS.filter((level) => typeof declared[level] === "string");
	if (order.length === 0) return "";
	const rank = VARIANT_LEVELS.indexOf(requested);
	if (rank < 0) return order[order.length - 1];
	const lower = order.filter((level) => VARIANT_LEVELS.indexOf(level) <= rank);
	return lower.length > 0 ? lower[lower.length - 1] : order[0];
}

/** Compose the `-m` value: `provider/model` plus an optional `#variant`. */
export function modelSpec(model, variant) {
	const base = String(model ?? "").trim();
	if (base.length === 0) return base;
	const chosen = typeof variant === "string" ? variant.trim() : "";
	if (chosen.length === 0) return base;
	if (base.includes("#")) return base;
	return `${base}#${chosen}`;
}
