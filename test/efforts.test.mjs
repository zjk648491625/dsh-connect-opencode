// Reasoning-effort support: declared options, fallback inference, mapping, spec.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const lib = "file:///C:/Users/zjk64/.dsh/profiles/desktop/vendor/dsh-connect-opencode/lib/";
const {
  VARIANT_LEVELS, declaredOptions, supportsReasoning, effortsFor, variantFor, modelSpec
} = await import(lib + "efforts.js");

let passed = 0, failed = 0;
const check = (name, cond, detail) => {
  if (cond) { passed++; console.log("  PASS", name); }
  else { failed++; console.log("  FAIL", name, detail ?? ""); }
};

console.log("== variant vocabulary ==");
{
  check("seven levels", VARIANT_LEVELS.length === 7, String(VARIANT_LEVELS.length));
  check("ordered weakest→strongest", VARIANT_LEVELS[0] === "none" && VARIANT_LEVELS[6] === "max");
}

// A catalogue shaped like OpenCode's own models.json.
const dir = await mkdtemp(join(tmpdir(), "oc-efforts-"));
const catalogueFile = join(dir, "models.json");
await writeFile(catalogueFile, JSON.stringify({
  opencode: {
    models: {
      "full-ladder": { reasoning: true, reasoning_options: [{ type: "effort", values: ["minimal", "low", "medium", "high", "xhigh", "max"] }] },
      "three-level": { reasoning: true, reasoning_options: [{ type: "effort", values: ["low", "high", "max"] }] },
      "toggle-only": { reasoning: true, reasoning_options: [{ type: "toggle" }] },
      "budget-only": { reasoning: true, reasoning_options: [{ type: "budget_tokens", min: 1024 }] },
      "no-reasoning": { reasoning: false, reasoning_options: [] }
    }
  },
  "github-copilot": {
    models: {
      "gpt-5.6-sol": { reasoning: true, reasoning_options: [{ type: "effort", values: ["low", "medium", "high"] }] }
    }
  }
}), "utf8");

console.log("== declared options are authoritative ==");
{
  const full = declaredOptions("opencode", "full-ladder", { file: catalogueFile });
  check("full ladder read", full.found && full.levels.length === 6, JSON.stringify(full));
  const three = declaredOptions("opencode", "three-level", { file: catalogueFile });
  check("three-level read", JSON.stringify(three.levels) === '["low","high","max"]', JSON.stringify(three.levels));
  const toggle = declaredOptions("opencode", "toggle-only", { file: catalogueFile });
  check("toggle has no effort levels", toggle.reasoning === true && toggle.levels.length === 0, JSON.stringify(toggle));
  const none = declaredOptions("opencode", "no-reasoning", { file: catalogueFile });
  check("non-reasoning flagged", none.found === true && none.reasoning === false);
  const missing = declaredOptions("opencode", "absent", { file: catalogueFile });
  check("absent model not found", missing.found === false);
  const other = declaredOptions("github-copilot", "gpt-5.6-sol", { file: catalogueFile });
  check("other provider read", other.levels.length === 3, JSON.stringify(other.levels));
}

console.log("== effort maps from the catalogue ==");
{
  const full = effortsFor("full-ladder", "opencode", { file: catalogueFile });
  check("full ladder map", Object.keys(full).length === 6, JSON.stringify(full));
  const three = effortsFor("three-level", "opencode", { file: catalogueFile });
  check("three-level map", JSON.stringify(Object.keys(three)) === '["low","high","max"]', JSON.stringify(three));
  check("toggle model gets no map", Object.keys(effortsFor("toggle-only", "opencode", { file: catalogueFile })).length === 0);
  check("budget model gets no map", Object.keys(effortsFor("budget-only", "opencode", { file: catalogueFile })).length === 0);
  check("non-reasoning gets no map", Object.keys(effortsFor("no-reasoning", "opencode", { file: catalogueFile })).length === 0);
  check("pinned model gets no map", Object.keys(effortsFor("full-ladder#high", "opencode", { file: catalogueFile })).length === 0);
}

console.log("== name fallback when the catalogue is silent ==");
{
  const empty = join(dir, "missing.json");
  check("gpt-5 reasons by name", Object.keys(effortsFor("gpt-5.6-sol", "x", { file: empty })).length === 3);
  check("llama-2 does not", Object.keys(effortsFor("llama-2-70b", "x", { file: empty })).length === 0);
  check("embedding does not", Object.keys(effortsFor("text-embedding-3", "x", { file: empty })).length === 0);
  check("supportsReasoning gpt-5", supportsReasoning("gpt-5.6-sol") === true);
  check("supportsReasoning llama-2", supportsReasoning("llama-2-70b") === false);
}

console.log("== variant mapping ==");
{
  const ladder = { minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };
  check("high → high", variantFor("high", ladder) === "high");
  check("max → max", variantFor("max", ladder) === "max");
  check("off → none", variantFor("off", ladder) === "");
  check("none → none", variantFor("none", ladder) === "");
  check("empty → none", variantFor("", ladder) === "");
  const three = { low: "low", high: "high", max: "max" };
  check("medium clamps down to low", variantFor("medium", three) === "low", variantFor("medium", three));
  check("xhigh clamps down to high", variantFor("xhigh", three) === "high");
  check("minimal clamps up to low", variantFor("minimal", three) === "low");
  check("no map → none", variantFor("high", {}) === "");
}

console.log("== model spec ==");
{
  check("appends variant", modelSpec("github-copilot/gpt-5.6-sol", "high") === "github-copilot/gpt-5.6-sol#high");
  check("no variant keeps model", modelSpec("a/b", "") === "a/b");
  check("no double suffix", modelSpec("a/b#high", "low") === "a/b#high");
  check("empty model", modelSpec("", "high") === "");
}

await rm(dir, { recursive: true, force: true });
console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
