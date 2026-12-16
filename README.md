# @zjk01/dsh-connect-opencode

Exposes the models your signed-in **OpenCode CLI** offers as ordinary models in DeepSeek Harness (DSH).

- OpenCode does the reasoning and runs its own tools (shell, file access, …) in the Session working directory.
- The harness keeps the conversation context, skills, scheduling and the rest of the tool layer.
- The model list is whatever `opencode models` reports — OpenCode Zen models (`opencode/*`, including free ones), GitHub Copilot (`github-copilot/*`) and more, subject to what you signed into OpenCode.

> This is not the "second opinion / independent code review" style plugin; it does not take over tool calling. It only wires models in.

## Requirements

1. OpenCode CLI installed and signed in, so `opencode models` lists models:

   ```powershell
   opencode --version
   opencode auth list
   opencode models
   ```

2. DSH `>=0.2.1-rc.2 <0.4.0-0`, Node `^24.22.3 || >=26.13.1`.

## Install

```powershell
npx dsh plugin --profile desktop add @zjk01/dsh-connect-opencode
```

After the first load, enable the provider under **Settings → OpenCode** and pick a model in the picker.

## Reasoning effort

Supported. OpenCode selects a reasoning variant with `-m provider/model#variant`, and this plugin maps DSH's reasoning level straight onto it:

- the available levels are inferred from the model name (`low` / `medium` / `high`, plus `xhigh` / `max` for the stronger reasoning models);
- models that do not reason (embeddings, older models) show no level and never receive the parameter;
- a `reasoning_effort` from DSH is resolved against the model's own ladder — anything above it clamps down to the nearest supported level, and `off` sends no suffix.

Pick a model and the effort selector appears in the composer's model picker.

## How it works

- The plugin starts a loopback-only OpenAI-compatible bridge on `127.0.0.1`.
- Each turn, the full DSH conversation is flattened into one labelled message and piped via stdin to `opencode run --format json`, so long prompts never hit the Windows command-line limit.
- OpenCode's JSON event stream (text deltas, tool events, usage) is translated back into OpenAI streaming chunks.
- A parseable `{"name","arguments"}` tool intent becomes a standard `tool_calls` reply for the harness (best-effort).
- The Session working directory is recovered from DSH's `working_directory` system context, so OpenCode's tools run in the same directory; a fixed directory can be set in the plugin settings.

## Settings

- **Overview**: CLI presence, version and path, model count, bridge state, enable switch.
- **Models**: search, hide models, reload the catalogue.
- **Settings**: agent (`plan` read-only / `build` editing), pinned working directory, connectivity test and route check.

Plugin state file: `~/.dsh/state/dsh-connect-opencode/settings.json`.

## Troubleshooting

- **No models**: make sure `opencode models` works locally. If the Zen API key expired, update it at <https://opencode.ai/console> and sign in again.
- **Auth errors**: check `opencode auth list`; GitHub Copilot OAuth is refreshed by OpenCode itself.
- **No tool use**: OpenCode runs tools in its own agent loop; pick the `build` agent (or the read-only operations `plan` allows).
- **Code changes not applied**: `file:` dependencies are copied into `node_modules`; sync and reload the plugin (or restart DSH).

## License

MIT
