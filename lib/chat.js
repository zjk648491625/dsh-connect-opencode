/**
 * A loopback OpenAI-compatible bridge in front of the OpenCode CLI.
 *
 * OpenCode is a local agent, not an HTTP model endpoint: `opencode run
 * --format json -m <model>` takes one message and streams JSON events. DSH —
 * and pi-ai underneath it — speak `/v1/chat/completions`. This module closes
 * the gap with a tiny HTTP server bound to 127.0.0.1 that flattens the whole
 * DSH conversation into one labelled message, asks the CLI, and translates the
 * CLI's text events back into OpenAI chunks. Nothing is exposed off the machine.
 *
 * Context: DSH is a stateless model client and sends the full history every
 * turn. The bridge serializes that history into a single message (OpenCode run
 * takes one prompt), so the harness remains the owner of conversation state.
 *
 * Tool calling (best-effort): OpenCode is an autonomous agent with its own tool
 * loop, which it runs itself in the turn's working directory. When the harness
 * also supplies OpenAI `tools`, the bridge lists them as available functions;
 * a parseable `{"name","arguments"}` reply is returned as standard
 * `tool_calls`. A model that answers directly is passed through as text.
 *
 * @module dsh-connect-opencode/chat
 */

import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

import {
	DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS, PLUGIN_NAME, PROVIDER_ID
} from "./constants.js";
import { resolveBinary, runChat } from "./cli.js";
import { effortsFor, variantFor } from "./efforts.js";

/** The models advertised before the first live `opencode models` lands. */
export const FALLBACK_MODELS = [
	{
		wire: "github-copilot/auto",
		displayName: "GitHub Copilot · auto",
		contextWindow: DEFAULT_CONTEXT_WINDOW,
		maxTokens: DEFAULT_MAX_TOKENS,
		// GitHub Copilot's auto routes to a reasoning-capable model.
		efforts: effortsFor("auto", "github-copilot")
	},
	{
		wire: "opencode/deepseek-v4.1-flash-free",
		displayName: "OpenCode · deepseek-v4.1-flash-free",
		contextWindow: DEFAULT_CONTEXT_WINDOW,
		maxTokens: DEFAULT_MAX_TOKENS,
		efforts: effortsFor("deepseek-v4.1-flash-free", "opencode")
	}
];

/** Keep for status/compat; the picker is driven by the live catalog. */
export const BRIDGE_MODEL = {
	id: FALLBACK_MODELS[0].wire,
	name: FALLBACK_MODELS[0].displayName,
	contextWindow: FALLBACK_MODELS[0].contextWindow,
	maxTokens: FALLBACK_MODELS[0].maxTokens
};

/** Friendly labels for the providers OpenCode commonly has signed in. */
const PROVIDER_LABELS = {
	"opencode": "OpenCode",
	"github-copilot": "GitHub Copilot",
	"anthropic": "Anthropic",
	"openai": "OpenAI",
	"google": "Google",
	"openrouter": "OpenRouter"
};

/** Translate a live `opencode models` row into a bridge entry. */
export function toBridgeModels(rows) {
	const source = Array.isArray(rows) ? rows : [];
	const seen = new Set();
	const models = [];
	for (const row of source) {
		const wire = typeof row?.wire === "string" ? row.wire.trim() : "";
		if (wire.length === 0 || seen.has(wire)) continue;
		seen.add(wire);
		const provider = typeof row?.provider === "string" && row.provider.length > 0 ? row.provider : wire.split("/")[0];
		const model = typeof row?.model === "string" && row.model.length > 0 ? row.model : wire.slice(provider.length + 1);
		const label = PROVIDER_LABELS[provider] ?? provider;
		models.push({
			wire,
			displayName: `${label} · ${model}`,
			contextWindow: row.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
			maxTokens: DEFAULT_MAX_TOKENS,
			// OpenCode takes a reasoning variant as `#suffix` on the model id.
			efforts: effortsFor(model, provider)
		});
	}
	return models.length > 0 ? models : FALLBACK_MODELS;
}

const BRIDGE_PREFIX = "/v1";

/** Flatten one OpenAI message's content into text. */
function contentText(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
		.filter(Boolean)
		.join("\n");
}

/** Present the harness tools as a neutral function list. */
function toolCatalog(tools) {
	if (!Array.isArray(tools) || tools.length === 0) return "";
	const lines = [];
	for (const tool of tools) {
		const fn = tool?.function ?? tool;
		const name = typeof fn?.name === "string" ? fn.name.trim() : "";
		if (name.length === 0) continue;
		const description = typeof fn?.description === "string" ? fn.description.trim() : "";
		let params = "";
		if (fn?.parameters && typeof fn.parameters === "object") {
			try { params = JSON.stringify(fn.parameters); } catch { /* ignore */ }
		}
		lines.push(`- ${name}(${params || "无参数"})${description ? ` — ${description}` : ""}`);
	}
	if (lines.length === 0) return "";
	return [
		"下面有可用函数，供你在需要时使用：",
		...lines,
		"",
		"如果需要调用函数，请只输出一个 JSON 对象，格式为 {\"name\":\"函数名\",\"arguments\":{参数名:值}}；如果不需要，直接回答。"
	].join("\n");
}

/**
 * The DSH working-directory service injects a required system context of the
 * exact form `Current working directory: "<path>".`. Recover it so OpenCode's
 * tools run in the same directory as the harness Session.
 */
function sessionWorkingDirectory(messages) {
	for (const message of messages) {
		if (message?.role !== "system" && message?.role !== "developer") continue;
		const text = contentText(message?.content);
		const match = text.match(/Current working directory:\s*("(?:[^"\\]|\\.)*")\s*\.?/);
		if (!match) continue;
		try {
			const dir = JSON.parse(match[1]);
			if (typeof dir === "string" && dir.length > 0) return dir;
		} catch { /* not a JSON string literal; ignore */ }
	}
	return "";
}

/**
 * Serialize the whole DSH conversation into the single prompt `opencode run`
 * reads, with explicit role labels and any tool catalog prepended.
 */
function foldSystem(messages, tools) {
	const parts = [];
	for (const message of messages) {
		const role = message?.role;
		const text = contentText(message?.content).trim();
		if (text.length === 0) continue;
		if (role === "tool") {
			const label = typeof message?.name === "string" && message.name.length > 0 ? message.name : "tool";
			parts.push(`[函数 ${label} 的返回结果]\n${text}`);
		} else if (role === "system" || role === "developer") parts.push(`[系统指令]\n${text}`);
		else if (role === "assistant") parts.push(`[助手]\n${text}`);
		else parts.push(`[用户]\n${text}`);
	}
	const catalog = toolCatalog(tools);
	const isPlainUserTurn =
		messages.length === 1 &&
		(messages[0]?.role === "user" || messages[0]?.role === undefined);
	const body = isPlainUserTurn ? contentText(messages[0]?.content) : parts.join("\n\n");
	const message = catalog.length > 0 ? `${catalog}\n\n${body}` : body;
	return { message, workingDir: sessionWorkingDirectory(messages) };
}

/** Parse a tool call emitted as a bare or fenced JSON object. */
function parseToolCall(text, tools) {
	if (typeof text !== "string") return null;
	const offered = new Set(
		(Array.isArray(tools) ? tools : [])
			.map((t) => (t?.function ?? t)?.name)
			.filter((n) => typeof n === "string" && n.length > 0)
	);
	if (offered.size === 0) return null;
	let trimmed = text.trim();
	const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
	if (fenced) trimmed = fenced[1].trim();
	if (!(trimmed.startsWith("{") && trimmed.endsWith("}"))) {
		const start = trimmed.indexOf("{");
		const end = trimmed.lastIndexOf("}");
		if (start < 0 || end <= start) return null;
		trimmed = trimmed.slice(start, end + 1);
	}
	let parsed;
	try { parsed = JSON.parse(trimmed); } catch { return null; }
	const name = typeof parsed?.name === "string" ? parsed.name.trim() : "";
	if (!offered.has(name)) return null;
	const args = parsed?.arguments && typeof parsed.arguments === "object" && !Array.isArray(parsed.arguments)
		? parsed.arguments
		: {};
	return { name, arguments: args };
}

/**
 * Yield text deltas from one OpenCode turn.
 *
 * The CLI's `text` events can be deltas or growing snapshots depending on the
 * version, so the bridge normalizes both: when the new text extends what we
 * already emitted, only the suffix is yielded.
 */
export async function* streamChat({ messages, model, reasoningEffort, tools, workingDir, agent, bin, signal, logger, runChatImpl }) {
	const run = typeof runChatImpl === "function" ? runChatImpl : runChat;
	const folded = foldSystem(messages, tools);
	const effectiveDir = workingDir || folded.workingDir || undefined;
	const executable = bin ?? resolveBinary();
	if (typeof executable !== "string" || executable.length === 0) {
		throw new Error("未找到 opencode 命令，请先安装 OpenCode CLI 并在设置里检查路径");
	}
	let accumulated = "";
	for await (const event of run({
		bin: executable,
		model,
		variant: reasoningEffort,
		agent,
		directory: effectiveDir,
		message: folded.message,
		signal,
		idleTimeoutMs: 240_000
	})) {
		if (event.type === "text") {
			const text = String(event.text ?? "");
			if (text.length === 0) continue;
			if (accumulated.length > 0 && text.startsWith(accumulated)) {
				const suffix = text.slice(accumulated.length);
				accumulated = text;
				if (suffix.length > 0) yield suffix;
			} else {
				accumulated += text;
				yield text;
			}
		} else if (event.type === "tool") {
			logger?.info?.(`opencode tool: ${event.tool ?? "tool"}`);
		} else if (event.type === "step") {
			// step_finish carries tokens/cost; the bridge does not price this route.
		} else if (event.type === "error") {
			throw new Error(`OpenCode 对话出错：${String(event.message ?? "unknown error").slice(0, 300)}`);
		}
	}
}

/** Write one OpenAI-shaped SSE frame. */
function writeChunk(res, payload) {
	res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

/** Decide whether an accumulated prefix could still turn into a tool call. */
function couldBeToolCall(text) {
	const trimmed = text.replace(/^\s+/, "");
	if (trimmed.length === 0) return true;
	if (trimmed.startsWith("{")) return true;
	if (trimmed.startsWith("```")) return true;
	return false;
}

/**
 * Start the loopback bridge.
 * @returns {Promise<{ baseUrl: string, close: () => Promise<void> }>}
 */
export async function startChatBridge({ models, workingDir, agent, bin, logger, runChatImpl }) {
	// Tests inject a fake CLI; production uses the real one.
	const runCli = typeof runChatImpl === "function" ? runChatImpl : runChat;
	const catalog = () => {
		try {
			const next = models?.();
			return Array.isArray(next) && next.length > 0 ? next : FALLBACK_MODELS;
		} catch {
			return FALLBACK_MODELS;
		}
	};

	const routeOf = (requested) => {
		const wanted = typeof requested === "string" ? requested.trim() : "";
		const match = catalog().find((entry) => entry.wire === wanted);
		return match ?? { wire: wanted, displayName: wanted || BRIDGE_MODEL.name };
	};

	const agentOf = () => {
		const value = typeof agent === "function" ? agent() : agent;
		return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
	};
	const binOf = () => (typeof bin === "function" ? bin() : bin);

	/**
	 * Resolve the reasoning variant for one request.
	 *
	 * DSH may send the level as `reasoning_effort` (OpenAI shape) or as a
	 * `reasoning: { effort }` object; both are accepted. A level the model does not
	 * advertise is clamped to its nearest one, and an unknown model simply gets no
	 * suffix so the CLI uses its default.
	 */
	const variantOf = (route, body) => {
		const raw = body?.reasoning_effort
			?? body?.reasoning?.effort
			?? body?.reasoning_effort_level
			?? "";
		const effort = typeof raw === "string" ? raw.trim() : "";
		if (effort.length === 0) return "";
		const declared = route?.efforts ?? {};
		if (Object.keys(declared).length === 0) return "";
		return variantFor(effort, declared);
	};

	const server = createServer(async (req, res) => {
		try {
			if (req.method === "GET" && req.url?.startsWith(`${BRIDGE_PREFIX}/models`)) {
				res.statusCode = 200;
				res.setHeader("content-type", "application/json; charset=utf-8");
				res.end(JSON.stringify({
					object: "list",
					data: catalog().map((entry) => ({ id: entry.wire, object: "model", owned_by: PROVIDER_ID }))
				}));
				return;
			}
			if (req.method !== "POST" || !req.url?.startsWith(`${BRIDGE_PREFIX}/chat/completions`)) {
				res.statusCode = 404;
				res.end(JSON.stringify({ error: { message: "not found" } }));
				return;
			}

			const chunks = [];
			for await (const chunk of req) chunks.push(chunk);
			let body = {};
			try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
			catch {
				res.statusCode = 400;
				res.end(JSON.stringify({ error: { message: "invalid json" } }));
				return;
			}

			const messages = Array.isArray(body.messages) ? body.messages : [];
			const tools = Array.isArray(body.tools) ? body.tools : [];
			const created = Math.floor(Date.now() / 1000);
			const id = `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 24)}`;
			const stream = body.stream !== false;
			const route = routeOf(body.model);
			const reportedModel = route.wire || BRIDGE_MODEL.id;
			const wd = typeof workingDir === "function" ? workingDir() : workingDir;
			const callArgs = {
				messages,
				model: route.wire,
				// DSH sends the chosen level as `reasoning_effort`; OpenCode takes it
				// as the `#variant` suffix, resolved against the model's ladder.
				reasoningEffort: variantOf(route, body),
				tools,
				workingDir: wd,
				agent: agentOf(),
				bin: binOf(),
				runChatImpl: runCli,
				logger
			};

			if (!stream) {
				let text = "";
				for await (const delta of streamChat(callArgs)) text += delta;
				const call = parseToolCall(text, tools);
				const message = call
					? { role: "assistant", content: null, tool_calls: [{
							id: `call_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
							type: "function",
							function: { name: call.name, arguments: JSON.stringify(call.arguments) }
						}] }
					: { role: "assistant", content: text };
				res.statusCode = 200;
				res.setHeader("content-type", "application/json; charset=utf-8");
				res.end(JSON.stringify({
					id, object: "chat.completion", created, model: reportedModel,
					choices: [{ index: 0, message, finish_reason: call ? "tool_calls" : "stop" }],
					usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
				}));
				return;
			}

			res.statusCode = 200;
			res.setHeader("content-type", "text/event-stream; charset=utf-8");
			res.setHeader("cache-control", "no-cache");
			res.setHeader("connection", "keep-alive");
			writeChunk(res, {
				id, object: "chat.completion.chunk", created, model: reportedModel,
				choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]
			});

			let emitted = 0;
			const full = [];
			let forwarding = tools.length === 0;
			for await (const delta of streamChat(callArgs)) {
				emitted += delta.length;
				full.push(delta);
				if (!forwarding && !couldBeToolCall(full.join(""))) forwarding = true;
				if (forwarding) {
					writeChunk(res, {
						id, object: "chat.completion.chunk", created, model: reportedModel,
						choices: [{ index: 0, delta: { content: delta }, finish_reason: null }]
					});
				}
			}

			const call = tools.length > 0 ? parseToolCall(full.join(""), tools) : null;
			if (call) {
				const callId = `call_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
				writeChunk(res, {
					id, object: "chat.completion.chunk", created, model: reportedModel,
					choices: [{ index: 0, delta: { tool_calls: [{
						index: 0, id: callId, type: "function",
						function: { name: call.name, arguments: JSON.stringify(call.arguments) }
					}] }, finish_reason: null }]
				});
				writeChunk(res, {
					id, object: "chat.completion.chunk", created, model: reportedModel,
					choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
					usage: { prompt_tokens: 0, completion_tokens: emitted, total_tokens: emitted }
				});
			} else {
				if (!forwarding) {
					writeChunk(res, {
						id, object: "chat.completion.chunk", created, model: reportedModel,
						choices: [{ index: 0, delta: { content: full.join("") }, finish_reason: null }]
					});
				}
				writeChunk(res, {
					id, object: "chat.completion.chunk", created, model: reportedModel,
					choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
					usage: { prompt_tokens: 0, completion_tokens: emitted, total_tokens: emitted }
				});
			}
			res.write("data: [DONE]\n\n");
			res.end();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			logger?.warn?.(`dsh-connect-opencode: bridge failed: ${message}`);
			if (!res.headersSent) {
				res.statusCode = 502;
				res.setHeader("content-type", "application/json; charset=utf-8");
				res.end(JSON.stringify({ error: { message } }));
				return;
			}
			writeChunk(res, { error: { message } });
			res.end();
		}
	});

	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	const listenPort = typeof address === "object" && address !== null ? address.port : 0;
	return {
		baseUrl: `http://127.0.0.1:${listenPort}${BRIDGE_PREFIX}`,
		async close() { await new Promise((resolve) => server.close(() => resolve())); }
	};
}

export { PLUGIN_NAME };






