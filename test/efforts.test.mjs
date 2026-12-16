// Reasoning-effort support: inference, mapping and the CLI model spec.
const lib = "file:///C:/Users/zjk64/.dsh/profiles/desktop/vendor/dsh-connect-opencode/lib/";
const {
  VARIANT_LEVELS, supportsReasoning, supportsExtendedLadder, effortsFor, variantFor, modelSpec
} = await import(lib + "efforts.js");

let passed = 0, failed = 0;
const check = (name, cond, detail) => {
  if (cond) { passed++; console.log("  PASS", name); }
  else { failed++; console.log("  FAIL", name, detail ?? ""); }
};

console.log("== variant vocabulary ==");
{
  check("seven levels", VARIANT_LEVELS.length === 7, String(VARIANT_LEVELS.length));
  check("includes none", VARIANT_LEVELS.includes("none"));
  check("includes max", VARIANT_LEVELS.includes("max"));
  check("ordered weakest→strongest", VARIANT_LEVELS[0] === "none" && VARIANT_LEVELS[6] === "max");
}

console.log("== reasoning detection ==");
{
  check("gpt-5 reasons", supportsReasoning("gpt-5.6-sol") === true);
  check("o3 reasons", supportsReasoning("o3-mini") === true);
  check("claude sonnet 5 reasons", supportsReasoning("claude-sonnet-5") === true);
  check("gemini 4 reasons", supportsReasoning("gemini-4-carbon") === true);
  check("deepseek reasoner", supportsReasoning("deepseek-reasoner") === true);
  check("llama-2 does not", supportsReasoning("llama-2-70b") === false);
  check("embedding does not", supportsReasoning("text-embedding-3-large") === false);
  check("gpt-4 plain does not", supportsReasoning("gpt-4") === false);
  check("extended ladder for gpt-5", supportsExtendedLadder("gpt-5.6-sol") === true);
  check("no extended for deepseek flash", supportsExtendedLadder("deepseek-v4.1-flash-free") === false);
}

console.log("== effort maps ==");
{
  const gpt5 = effortsFor("gpt-5.6-sol", "github-copilot");
  check("gpt-5 gets extended ladder", Object.keys(gpt5).length === 5 && "max" in gpt5, JSON.stringify(gpt5));
  const claude = effortsFor("claude-sonnet-5");
  check("claude sonnet 5 extended", "xhigh" in claude, JSON.stringify(claude));
  const flash = effortsFor("deepseek-v4.1-flash-free", "opencode");
  check("flash gets three levels", Object.keys(flash).length === 3, JSON.stringify(flash));
  const emb = effortsFor("text-embedding-3");
  check("embedding gets none", Object.keys(emb).length === 0);
  const pinned = effortsFor("gpt-5#high");
  check("already-pinned model gets none", Object.keys(pinned).length === 0);
  const unknownChat = effortsFor("acme-super-chat");
  check("unknown chat model gets safe ladder", Object.keys(unknownChat).length === 3, JSON.stringify(unknownChat));
}

console.log("== variant mapping ==");
{
  const gpt5 = effortsFor("gpt-5.6-sol");
  check("high → high", variantFor("high", gpt5) === "high");
  check("max → max", variantFor("max", gpt5) === "max");
  check("off → none", variantFor("off", gpt5) === "");
  check("none → none", variantFor("none", gpt5) === "");
  check("empty → none", variantFor("", gpt5) === "");
  const three = effortsFor("deepseek-v4.1-flash-free");
  check("clamp max down to high", variantFor("max", three) === "high", variantFor("max", three));
  check("clamp xhigh down to high", variantFor("xhigh", three) === "high");
  check("minimal clamps up to low", variantFor("minimal", three) === "low", variantFor("minimal", three));
  check("no map → none", variantFor("high", {}) === "");
}

console.log("== model spec ==");
{
  check("appends variant", modelSpec("github-copilot/gpt-5.6-sol", "high") === "github-copilot/gpt-5.6-sol#high");
  check("no variant keeps model", modelSpec("github-copilot/gpt-5.6-sol", "") === "github-copilot/gpt-5.6-sol");
  check("no double suffix", modelSpec("a/b#high", "low") === "a/b#high");
  check("empty model", modelSpec("", "high") === "");
}

console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
