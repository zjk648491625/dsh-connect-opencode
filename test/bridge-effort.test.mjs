// End-to-end: the bridge must turn `reasoning_effort` into a `#variant` on the CLI.
// The CLI itself is stubbed so this runs offline; it records the model spec.
const lib = "file:///C:/Users/zjk64/.dsh/profiles/desktop/vendor/dsh-connect-opencode/lib/";
const { startChatBridge } = await import(lib + "chat.js");

let passed = 0, failed = 0;
const check = (name, cond, detail) => {
  if (cond) { passed++; console.log("  PASS", name); }
  else { failed++; console.log("  FAIL", name, detail ?? ""); }
};

// Stub the CLI by replacing the module the bridge imports.
const seen = [];
const cliPath = lib + "cli.js";
const realCli = await import(cliPath);
const originalRunChat = realCli.runChat;

const catalog = [
  { wire: "github-copilot/gpt-5.6-sol", displayName: "GPT-5.6", efforts: { low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" } },
  { wire: "opencode/deepseek-v4.1-flash-free", displayName: "Flash", efforts: { low: "low", medium: "medium", high: "high" } },
  { wire: "acme/embed-1", displayName: "Embed", efforts: {} }
];

const bridge = await startChatBridge({
  catalog: () => catalog,
  models: () => catalog,
  workingDir: () => "",
  agent: () => undefined,
  bin: () => "stub-opencode",
  // The bridge calls streamChat → runChat; capture the model spec it builds.
  runChatImpl: async function* (options) {
    seen.push({ model: options.model, variant: options.variant });
    yield { type: "text", text: "ok" };
  }
});

const ask = async (model, extra = {}) => {
  const r = await fetch(`${bridge.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], stream: false, ...extra })
  });
  return { status: r.status, text: await r.text() };
};

console.log("== reasoning_effort reaches the CLI ==");
{
  seen.length = 0;
  const r = await ask("github-copilot/gpt-5.6-sol", { reasoning_effort: "high" });
  check("request succeeded", r.status === 200, r.text.slice(0, 200));
  check("CLI saw the variant", seen.at(-1)?.variant === "high", JSON.stringify(seen.at(-1)));
  check("CLI saw the bare model", seen.at(-1)?.model === "github-copilot/gpt-5.6-sol", JSON.stringify(seen.at(-1)));
}

console.log("== clamping to the model's ladder ==");
{
  seen.length = 0;
  await ask("opencode/deepseek-v4.1-flash-free", { reasoning_effort: "max" });
  check("max clamps to high for a 3-level model", seen.at(-1)?.variant === "high", JSON.stringify(seen.at(-1)));
}

console.log("== off sends no variant ==");
{
  seen.length = 0;
  await ask("github-copilot/gpt-5.6-sol", { reasoning_effort: "off" });
  check("off → empty variant", seen.at(-1)?.variant === "", JSON.stringify(seen.at(-1)));
}

console.log("== a non-reasoning model ignores the level ==");
{
  seen.length = 0;
  await ask("acme/embed-1", { reasoning_effort: "high" });
  check("no ladder → no variant", seen.at(-1)?.variant === "", JSON.stringify(seen.at(-1)));
}

console.log("== no effort → default ==");
{
  seen.length = 0;
  await ask("github-copilot/gpt-5.6-sol");
  check("absent → empty variant", seen.at(-1)?.variant === "", JSON.stringify(seen.at(-1)));
}

await bridge.close();
console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
