/**
 * Thin driver around the local `opencode` CLI.
 *
 * OpenCode is an agent, not an HTTP model endpoint: `opencode run --format
 * json` takes one message (stdin works, so long prompts cannot hit the Windows
 * command-line limit) and streams newline-delimited JSON events
 * (`step_start`, `text`, `tool_use`, `step_finish`, `error`). This module finds
 * the binary, lists its models and turns one run into an async generator.
 *
 * @module dsh-connect-opencode/cli
 */

import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Build the usual install locations for the npm/nvs packaged binary. */
function candidates() {
	const list = [];
	const env = process.env;
	if (typeof env.OPENCODE_BIN === "string" && env.OPENCODE_BIN.trim().length > 0) {
		list.push(env.OPENCODE_BIN.trim());
	}
	if (process.platform === "win32") {
		const bases = [env.LOCALAPPDATA, env.APPDATA, env.ProgramFiles, env["ProgramFiles(x86)"]]
			.filter((base) => typeof base === "string" && base.length > 0);
		for (const base of bases) {
			list.push(join(base, "nvs", "default", "node_modules", "@opencode", "cli", "bin", "opencode.exe"));
			list.push(join(base, "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe"));
			list.push(join(base, "nodejs", "node_modules", "@opencode", "cli", "bin", "opencode.exe"));
			list.push(join(base, "Programs", "opencode", "opencode.exe"));
		}
	} else {
		list.push("/usr/local/bin/opencode", "/opt/homebrew/bin/opencode", join(env.HOME ?? "", ".opencode", "bin", "opencode"));
	}
	return list;
}

/** Resolve an executable path for the CLI, or undefined when it is missing. */
export function resolveBinary() {
	for (const candidate of candidates()) {
		if (candidate.length > 0 && existsSync(candidate)) return candidate;
	}
	// Fall back to PATH: on Windows the npm shim is a .cmd that points at the
	// real .exe inside node_modules, which we can parse.
	try {
		const lookup = process.platform === "win32" ? "where.exe" : "which";
		const found = execFileSync(lookup, ["opencode"], { encoding: "utf8", timeout: 10_000, windowsHide: true });
		for (const line of found.split(/\r?\n/)) {
			const hit = line.trim();
			if (hit.length === 0) continue;
			if (hit.toLowerCase().endsWith(".exe") && existsSync(hit)) return hit;
			if (hit.toLowerCase().endsWith(".cmd") && existsSync(hit)) {
				try {
					const content = readFileSync(hit, "utf8");
					const match = content.match(/node_modules[\\/]@opencode[\\/]cli[\\/]bin[\\/]opencode\.exe/i);
					if (match) {
						const exe = join(dirname(hit), match[0]);
						if (existsSync(exe)) return exe;
					}
				} catch { /* keep looking */ }
			}
			if (existsSync(hit)) return hit;
		}
	} catch { /* not on PATH */ }
	return undefined;
}

/** Parse `opencode models` output into wire ids like `opencode/xxx`. */
export function parseModels(stdout) {
	const models = [];
	const seen = new Set();
	for (const raw of String(stdout ?? "").split(/\r?\n/)) {
		const line = raw.trim();
		if (line.length === 0 || /\s/.test(line)) continue;
		const match = /^([A-Za-z0-9._-]+)\/(.+)$/.exec(line);
		if (!match) continue;
		if (seen.has(line)) continue;
		seen.add(line);
		models.push({ wire: line, provider: match[1], model: match[2] });
	}
	return models;
}

/** Read the CLI version (best effort). */
export async function version(bin) {
	try {
		const { stdout } = await execFileAsync(bin, ["--version"], { timeout: 20_000, windowsHide: true });
		return String(stdout ?? "").trim();
	} catch {
		return "";
	}
}

/** List the models the signed-in CLI currently offers. */
export async function listModels(bin, { timeoutMs = 60_000 } = {}) {
	const { stdout } = await execFileAsync(bin, ["models"], {
		timeout: timeoutMs,
		windowsHide: true,
		maxBuffer: 8 * 1024 * 1024
	});
	return parseModels(stdout);
}

/**
 * Run one OpenCode turn and yield its events.
 *
 * @param {object} options
 * @param {string} options.bin resolved CLI path
 * @param {string} options.model wire id (`provider/model`)
 * @param {string} [options.agent] agent id (`plan` / `build` / …)
 * @param {string} [options.directory] working directory for the agent's tools
 * @param {string} options.message the prompt (written to stdin)
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.idleTimeoutMs]
 * @returns {AsyncGenerator<{type: string}>}
 */
export async function* runChat({ bin, model, variant, agent, directory, message, signal, idleTimeoutMs = 240_000 }) {
	// OpenCode selects a reasoning variant with `#variant` on the model id.
	const spec = typeof variant === "string" && variant.length > 0 && !String(model).includes("#")
		? `${model}#${variant}`
		: model;
	const args = ["run", "--format", "json", "-m", spec];
	if (typeof agent === "string" && agent.trim().length > 0) args.push("--agent", agent.trim());
	const cwd = typeof directory === "string" && directory.length > 0 && existsSync(directory) ? directory : undefined;

	const child = spawn(bin, args, {
		cwd,
		windowsHide: true,
		stdio: ["pipe", "pipe", "pipe"],
		env: { ...process.env }
	});

	let stderr = "";
	child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk.toString()}`.slice(-4000); });
	child.stdin.on("error", () => { /* the child may exit before reading stdin */ });
	child.stdin.end(message ?? "", "utf8");

	let timedOut = false;
	let timer;
	const arm = () => {
		if (timer !== undefined) clearTimeout(timer);
		timer = setTimeout(() => {
			timedOut = true;
			try { child.kill(); } catch { /* already gone */ }
		}, idleTimeoutMs);
		if (typeof timer.unref === "function") timer.unref();
	};
	arm();

	const onAbort = () => { try { child.kill(); } catch { /* already gone */ } };
	if (signal !== undefined) {
		if (signal.aborted) onAbort();
		else signal.addEventListener("abort", onAbort, { once: true });
	}

	const exit = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
	const lines = createInterface({ input: child.stdout });
	try {
		for await (const line of lines) {
			const text = line.trim();
			if (text.length === 0) continue;
			arm();
			let event;
			try { event = JSON.parse(text); } catch { continue; }
			const type = event?.type;
			if (type === "text" && typeof event.part?.text === "string") {
				yield { type: "text", text: event.part.text };
			} else if (type === "tool_use") {
				yield { type: "tool", tool: event.part?.tool, input: event.part?.state?.input };
			} else if (type === "step_finish") {
				yield { type: "step", reason: event.part?.reason, tokens: event.part?.tokens, cost: event.part?.cost };
			} else if (type === "error") {
				yield { type: "error", message: event.error?.message ?? event.message ?? "OpenCode 返回错误" };
			}
		}
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		lines.close();
		if (signal !== undefined) signal.removeEventListener?.("abort", onAbort);
	}

	const code = await exit;
	if (timedOut) {
		yield { type: "error", message: `OpenCode 超时（${Math.round(idleTimeoutMs / 1000)} 秒无输出）` };
	} else if (signal?.aborted === true) {
		yield { type: "error", message: "OpenCode 请求已取消" };
	} else if (code !== 0) {
		yield { type: "error", message: (stderr.trim() || `opencode run 退出码 ${code}`).slice(0, 400) };
	}
}

