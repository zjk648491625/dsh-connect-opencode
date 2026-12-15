/**
 * Constants for the OpenCode model bridge.
 *
 * OpenCode is a local CLI agent (`opencode run`) that speaks to the providers
 * you signed into it (OpenCode Zen, GitHub Copilot, …). It has no plain
 * OpenAI-compatible HTTP endpoint, so this plugin drives the CLI and wraps its
 * JSON event stream in an OpenAI-compatible loopback bridge, letting DSH use
 * OpenCode's signed-in models as an ordinary model provider.
 *
 * @module dsh-connect-opencode/constants
 */

/** The npm package name (used by the client module loader). */
export const PACKAGE_NAME = "@zjk01/dsh-connect-opencode";

/** The runtime/plugin name. Kept bare: it is the settings namespace and the /plugins/<id>/ route prefix. */
export const PLUGIN_NAME = "dsh-connect-opencode";

/** The llm provider id shown in the model picker. */
export const PROVIDER_ID = "opencode";

/** Display name in the model picker. */
export const PROVIDER_DISPLAY_NAME = "OpenCode";

/** How long (ms) the model catalogue is cached before a refresh is attempted. */
export const MODELS_TTL_MS = 10 * 60_000;

/**
 * The idle timeout for one CLI turn. OpenCode is an agent that may run several
 * tool rounds, so this is deliberately generous; text is streamed as it comes.
 */
export const STREAM_IDLE_TIMEOUT_MS = 300_000;

/** Fallback model metadata when the CLI does not describe a model. */
export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_TOKENS = 8_192;

/** Names used by the local status/action routes. */
export const STATUS_PATH = `/plugins/${PLUGIN_NAME}/status`;
export const ACTION_PATH = `/plugins/${PLUGIN_NAME}/action`;

/** The settings section id in the web UI. */
export const SETTINGS_SECTION_ID = PLUGIN_NAME;
