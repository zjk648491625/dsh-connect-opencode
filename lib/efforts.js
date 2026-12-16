/**
 * Reasoning effort support for the OpenCode bridge.
 *
 * OpenCode selects a reasoning variant with the `#variant` suffix on `-m`:
 *
 *     opencode run -m provider/model#high
 *
 * Its variant vocabulary is exactly the seven levels below (read from the CLI's
 * own schema). Not every model accepts them — a model without reasoning support
 * ignores or rejects the suffix — so this module decides, per model, which levels
 * are worth offering:
 *
 *  - a model known to reason gets the full ladder it can plausibly take;
 *  - a model known not to reason gets none (the picker then shows no effort UI);
 *  - an unknown model gets a conservative `low`/`medium`/`high` ladder, because
 *    OpenCode itself falls back to the model's default variant when a suffix is
 *    not understood, so offering the common three is safe.
 *
 * @module dsh-connect-opencode/efforts
 */

/** Every variant name OpenCode accepts, weakest to strongest. */
export const VARIANT_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** The subset offered when a model's reasoning ability is unknown. */
const SAFE_LEVELS = ["low", "medium", "high"];

/**
 * Model families whose names end in a size/quality marker rather than a
 * reasoning marker. Kept explicit so the table reads as data.
 */
const NO_REASONING = [
	/embed/i, /rerank/i, /whisper/i, /tts/i, /audio/i, /image/i, /vision-only/i,
	/gpt-3\.5/i, /gpt-4(?!o|-turbo-2024)/i, /claude-2/i, /claude-instant/i,
	/llama-?2/i, /mixtral-8x7b/i, /gemma-2-9b/i
];

/** Families that expose a thinking budget or reasoning level. */
const REASONING_FAMILIES = [
	// OpenAI o-series and GPT-5+ reasoning models
	/\bo[1-9]\b/i, /\bo[1-9]-/i, /gpt-5/i, /gpt-6/i, /codex/i,
	// Anthropic extended thinking
	/claude-(sonnet|opus|haiku)-(3[.-]7|4|5|6|7)/i, /claude-fable/i,
	// Google
	/gemini-(2\.5|3|4|5|6)/i, /gemini-[2-9]-/i,
	// DeepSeek reasoner / v4+
	/deepseek-(r1|reasoner|v4)/i,
	// Others with documented thinking controls
	/glm-(4\.[5-9]|5|6)/i, /qwen-?3/i, /kimi-k[2-9]/i, /grok-[3-9]/i,
	/magistral/i, /minimax-m[2-9]/i, /seed-(oss|1\.[6-9])/i, /step-[3-9]/i
];

/** Families that accept the extended ladder (xhigh / max), not just three. */
const EXTENDED_FAMILIES = [
	/gpt-5/i, /gpt-6/i, /codex/i, /claude-(opus|sonnet)-(5|6|7)/i,
	/gemini-(3|4|5|6)/i, /deepseek-(r1|reasoner)/i, /grok-[4-9]/i
];

/** Whether a model name looks like it supports reasoning at all. */
export function supportsReasoning(modelName) {
	const name = String(modelName ?? "");
	if (name.length === 0) return false;
	for (const pattern of NO_REASONING) if (pattern.test(name)) return false;
	for (const pattern of REASONING_FAMILIES) if (pattern.test(name)) return true;
	return false;
}

/** Whether a model accepts the wider ladder. */
export function supportsExtendedLadder(modelName) {
	const name = String(modelName ?? "");
	for (const pattern of EXTENDED_FAMILIES) if (pattern.test(name)) return true;
	return false;
}

/**
 * The effort map to hand to DSH: `{ low: "low", medium: "medium", … }`.
 *
 * An empty object means "offer no effort UI", which the adapter turns into
 * `reasoning: false`.
 *
 * @param {string} modelName the bare model id (no provider prefix)
 * @param {string} [provider] the OpenCode provider id, for provider-level quirks
 * @returns {Record<string, string>}
 */
export function effortsFor(modelName, provider) {
	const name = String(modelName ?? "");
	if (name.length === 0) return {};

	// A model that declares its own variant suffix already carries the choice.
	if (name.includes("#")) return {};

	if (!supportsReasoning(name)) {
		// Unknown-but-plausible chat models still get the safe ladder: OpenCode
		// falls back to the model's default when a variant is not understood.
		const looksLikeChat = /\b(chat|instruct|turbo|pro|plus|max|flash|sonnet|opus|haiku|large|medium|small|mini|nano|luna|sol|astra|fable|carbon|hydrogen|neon)\b/i.test(name);
		const knownNonReasoning = NO_REASONING.some((pattern) => pattern.test(name));
		if (knownNonReasoning || !looksLikeChat) return {};
		return Object.fromEntries(SAFE_LEVELS.map((level) => [level, level]));
	}

	const levels = supportsExtendedLadder(name)
		? ["low", "medium", "high", "xhigh", "max"]
		: ["low", "medium", "high"];
	return Object.fromEntries(levels.map((level) => [level, level]));
}

/**
 * Translate a DSH reasoning effort id into an OpenCode variant.
 *
 * DSH ids are the same words OpenCode uses, but callers may send `off`/`none`
 * or a level the model does not advertise; those fall back sensibly.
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
	// An exact advertised level wins.
	if (typeof declared[requested] === "string") return declared[requested];
	// Otherwise clamp to the nearest advertised level.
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
	// Do not double-append if the caller already pinned a variant.
	if (base.includes("#")) return base;
	return `${base}#${chosen}`;
}
