import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const sdkEntry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
const tuiEntry = fileURLToPath(import.meta.resolve("@earendil-works/pi-tui"));
const extensionEntry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const jiti = createJiti(import.meta.url, {
  moduleCache: false,
  alias: { "@earendil-works/pi-coding-agent": sdkEntry, "@earendil-works/pi-tui": tuiEntry },
});
const extension = await jiti.import("../src/index.ts");
const sdk = await import(sdkEntry);
const tui = await import(tuiEntry);

const root = mkdtempSync(join(tmpdir(), "pi-skill-arguments-"));
const agentDir = join(root, "agent");
const cwd = join(root, "project");
const skillsRoot = join(root, "skills");
mkdirSync(agentDir, { recursive: true });
mkdirSync(cwd, { recursive: true });

function writeSkill(name, frontmatterLines, body) {
  const dir = join(skillsRoot, name);
  mkdirSync(dir, { recursive: true });
  const frontmatter = ["---", `name: ${name}`, ...frontmatterLines, "---"].join("\n");
  writeFileSync(join(dir, "SKILL.md"), `${frontmatter}\n\n${body}\n`);
  return dir;
}

const issueDir = writeSkill(
  "fix-issue",
  ["description: Fix a GitHub issue.", 'argument-hint: "[issue-number] [branch]"', "arguments: [issue, branch]"],
  "Fix issue $0 (also $issue) on $1. Raw: $ARGUMENTS",
);
writeSkill(
  "no-placeholder",
  ["description: Skill without placeholders.", 'argument-hint: "[topic]"'],
  "Answer the question.",
);
const noHintDir = writeSkill("no-hint", ["description: Skill without an argument hint."], "Value: $0");

let checks = 0;
function check(condition, detail = "") {
  assert.ok(condition, detail);
  checks++;
}

const settingsManager = sdk.SettingsManager.inMemory();
const resourceLoader = new sdk.DefaultResourceLoader({
  cwd,
  agentDir,
  settingsManager,
  noExtensions: true,
  noSkills: true,
  noContextFiles: true,
  additionalSkillPaths: [skillsRoot],
  extensionFactories: [extension.default],
});
await resourceLoader.reload();
check(resourceLoader.getExtensions().errors.length === 0, JSON.stringify(resourceLoader.getExtensions().errors));

const { session } = await sdk.createAgentSession({
  cwd,
  agentDir,
  resourceLoader,
  settingsManager,
  sessionManager: sdk.SessionManager.inMemory(cwd),
});
await session.bindExtensions({ mode: "print" });

try {
  const commands = resourceLoader
    .getSkills()
    .skills.map((skill) => ({
      name: `skill:${skill.name}`,
      description: skill.description,
      source: "skill",
      sourceInfo: skill.sourceInfo,
    }));
  const skills = extension.collectSkillMetadata(commands);
  check(skills.size === 3, `collected ${skills.size} skills`);
  const issue = skills.get("fix-issue");
  check(issue.argumentHint === "[issue-number] [branch]", String(issue.argumentHint));
  check(issue.argumentNames.join() === "issue,branch", issue.argumentNames.join());
  check(skills.get("no-hint").argumentHint === undefined, "no-hint carries a hint");
  check(issue.filePath === join(issueDir, "SKILL.md"));
  check(issue.body === "Fix issue $0 (also $issue) on $1. Raw: $ARGUMENTS");

  // The completion list keeps the plain command name, the hint lands in the input line.
  const provider = extension.createSkillHintProvider(
    new tui.CombinedAutocompleteProvider(
      commands.map((command) => ({ name: command.name, description: command.description })),
      cwd,
    ),
    () => skills,
  );
  const suggestions = await provider.getSuggestions(["/fix"], 0, 4, { signal: new AbortController().signal });
  check(suggestions.items.some((item) => item.value === "skill:fix-issue"));
  check(
    !suggestions.items.some((item) => item.label.includes("[")),
    suggestions.items.map((item) => item.label).join(" | "),
  );

  const selected = suggestions.items.find((item) => item.value === "skill:fix-issue");
  const applied = provider.applyCompletion(["/fix"], 0, 4, selected, "/fix");
  check(applied.lines[0] === "/skill:fix-issue [issue-number] [branch]", applied.lines[0]);
  check(applied.cursorCol === "/skill:fix-issue ".length, String(applied.cursorCol));

  const noHint = await provider.getSuggestions(["/no-h"], 0, 5, { signal: new AbortController().signal });
  const noHintItem = noHint.items.find((item) => item.value === "skill:no-hint");
  check(noHintItem !== undefined, "no-hint command is missing");
  const noHintApplied = provider.applyCompletion(["/no-h"], 0, 5, noHintItem, "/no-h");
  check(!noHintApplied.lines[0].includes("["), noHintApplied.lines[0]);

  // An invocation with placeholders is expanded with the arguments.
  const expanded = await session.extensionRunner.emitInput("/skill:fix-issue 42 dev", undefined, "rpc", undefined);
  check(expanded.action === "transform", expanded.action);
  check(
    expanded.text ===
      `<skill name="fix-issue" location="${join(issueDir, "SKILL.md")}">\nReferences are relative to ${issueDir}.\n\nFix issue 42 (also 42) on dev. Raw: 42 dev\n</skill>`,
    expanded.text,
  );
  check(sdk.parseSkillBlock(expanded.text) !== null, "the block must parse as a skill block");

  // A skill without placeholders is left to Pi.
  const untouched = await session.extensionRunner.emitInput(
    "/skill:no-placeholder topic words",
    undefined,
    "rpc",
    undefined,
  );
  check(untouched.action === "continue", untouched.action);

  // The hint is removed before the invocation is expanded.
  const withHint = await session.extensionRunner.emitInput(
    "/skill:fix-issue [issue-number] [branch] 42 dev",
    undefined,
    "rpc",
    undefined,
  );
  check(withHint.action === "transform", withHint.action);
  check(!withHint.text.includes("[issue-number]"), withHint.text);
  check(withHint.text.includes("Fix issue 42 (also 42) on dev."), withHint.text);

  // Unknown skills and plain text pass through, an invocation without arguments still expands.
  for (const text of ["/skill:unknown 42", "hello world"]) {
    const result = await session.extensionRunner.emitInput(text, undefined, "rpc", undefined);
    check(result.action === "continue", `${text}: ${result.action}`);
  }
  const withoutArguments = await session.extensionRunner.emitInput("/skill:fix-issue", undefined, "rpc", undefined);
  check(withoutArguments.action === "transform", withoutArguments.action);
  check(withoutArguments.text.includes("Fix issue $0 (also ) on $1."), withoutArguments.text);
  const fromExtension = await session.extensionRunner.emitInput(
    "/skill:fix-issue 42 dev",
    undefined,
    "extension",
    undefined,
  );
  check(fromExtension.action === "continue", fromExtension.action);

  // Pi lists the skills it found when it loaded resources. A skill removed since then keeps its
  // command while the file it points at is gone; neither the completion nor the input handler
  // may read that file.
  rmSync(noHintDir, { recursive: true });
  const afterRemoval = extension.collectSkillMetadata(commands);
  check(afterRemoval.size === 2, `collected ${afterRemoval.size} skills`);
  check(!afterRemoval.has("no-hint"), "a removed skill must not be collected");

  const providerAfterRemoval = extension.createSkillHintProvider(
    new tui.CombinedAutocompleteProvider(
      commands.map((command) => ({ name: command.name, description: command.description })),
      cwd,
    ),
    () => extension.collectSkillMetadata(commands),
  );
  const removedSuggestions = await providerAfterRemoval.getSuggestions(["/no-h"], 0, 5, {
    signal: new AbortController().signal,
  });
  const removedItem = removedSuggestions.items.find((item) => item.value === "skill:no-hint");
  const removedApplied = providerAfterRemoval.applyCompletion(["/no-h"], 0, 5, removedItem, "/no-h");
  check(removedApplied.lines[0] === "/skill:no-hint ", removedApplied.lines[0]);

  const removedInput = await session.extensionRunner.emitInput("/skill:no-hint 42", undefined, "rpc", undefined);
  check(removedInput.action === "continue", removedInput.action);

  session.dispose();

  // The package loads through its manifest as well.
  const packageLoader = new sdk.DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager: sdk.SettingsManager.inMemory({
      packages: [fileURLToPath(new URL("..", import.meta.url))],
    }),
    noContextFiles: true,
  });
  await packageLoader.reload();
  check(packageLoader.getExtensions().errors.length === 0, JSON.stringify(packageLoader.getExtensions().errors));
  check(
    packageLoader.getExtensions().extensions.filter((item) => item.path === extensionEntry).length === 1,
    "the package manifest must load the extension",
  );

  console.log(`Passed ${checks} assertions against real skills, the real Pi provider, and a real session.`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
