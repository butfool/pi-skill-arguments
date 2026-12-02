import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	buildSkillBlock,
	containsSkillMarker,
	dimHintInLine,
	expandSkillInvocation,
	hintForAutocompleteItem,
	insertHintAtCursor,
	markerForCommandValue,
	removeText,
	splitArguments,
	stripHintsFromText,
	substituteSkillArguments,
	type SkillArgumentMetadata,
} from "../src/skill-arguments.ts";

function metadata(overrides: Partial<SkillArgumentMetadata> = {}): SkillArgumentMetadata {
	return {
		name: "demo",
		filePath: "/skills/demo/SKILL.md",
		baseDir: "/skills/demo",
		body: "Body without placeholders",
		argumentNames: [],
		...overrides,
	};
}

describe("splitArguments", () => {
	it("splits on whitespace", () => {
		assert.deepEqual(splitArguments("hello world"), ["hello", "world"]);
	});

	it("keeps quoted values together", () => {
		assert.deepEqual(splitArguments('"hello world" second'), ["hello world", "second"]);
	});

	it("supports single quotes", () => {
		assert.deepEqual(splitArguments("'hello world'"), ["hello world"]);
	});

	it("keeps apostrophes inside words literal", () => {
		assert.deepEqual(splitArguments("don't stop"), ["don't", "stop"]);
	});

	it("keeps empty quoted values", () => {
		assert.deepEqual(splitArguments('"" second'), ["", "second"]);
	});

	it("keeps unclosed quotes literal", () => {
		assert.deepEqual(splitArguments('"unclosed'), ['"unclosed']);
	});

	it("keeps an escaped quote as text", () => {
		assert.deepEqual(splitArguments('"say \\"hi\\""'), ['say "hi"']);
	});

	it("returns an empty list for empty input", () => {
		assert.deepEqual(splitArguments(""), []);
	});
});

describe("substituteSkillArguments", () => {
	it("returns null when the body has no placeholder", () => {
		assert.equal(substituteSkillArguments("Nothing to replace", "value", []), null);
	});

	it("expands $ARGUMENTS to the argument string as typed", () => {
		const result = substituteSkillArguments("Fix issue $ARGUMENTS", "42", []);
		assert.equal(result?.body, "Fix issue 42");
		assert.equal(result?.receivedArgument, true);
	});

	it("expands $ARGUMENTS to the raw string including quotes", () => {
		const result = substituteSkillArguments("Fix issue $ARGUMENTS", '"hello world" second', []);
		assert.equal(result?.body, 'Fix issue "hello world" second');
	});

	it("expands $ARGUMENTS to an empty string without arguments", () => {
		const result = substituteSkillArguments("Fix issue $ARGUMENTS", "", []);
		assert.equal(result?.body, "Fix issue ");
		assert.equal(result?.receivedArgument, false);
	});

	it("uses 0-based positions for $N", () => {
		const result = substituteSkillArguments("first=$0 second=$1", "hello world", []);
		assert.equal(result?.body, "first=hello second=world");
	});

	it("uses 0-based positions for $ARGUMENTS[N]", () => {
		const result = substituteSkillArguments("first=$ARGUMENTS[0] second=$ARGUMENTS[1]", "hello world", []);
		assert.equal(result?.body, "first=hello second=world");
	});

	it("keeps an indexed placeholder without argument literal", () => {
		const result = substituteSkillArguments("first=$0 second=$1", "hello", []);
		assert.equal(result?.body, "first=hello second=$1");
		assert.equal(result?.receivedArgument, true);
	});

	it("expands named arguments by position", () => {
		const result = substituteSkillArguments("issue=$issue branch=$branch", "42 main", ["issue", "branch"]);
		assert.equal(result?.body, "issue=42 branch=main");
	});

	it("maps the first declared name to the first argument", () => {
		const result = substituteSkillArguments("branch=$branch", "42 main", ["branch"]);
		assert.equal(result?.body, "branch=42");
	});

	it("expands a named argument without value to an empty string", () => {
		const result = substituteSkillArguments("branch=[$branch]", "42", ["issue", "branch"]);
		assert.equal(result?.body, "branch=[]");
		assert.equal(result?.receivedArgument, true);
	});

	it("does not intercept a body whose only placeholder name is undeclared", () => {
		assert.equal(substituteSkillArguments("value=$unknown", "42", ["issue"]), null);
	});

	it("keeps an undeclared name literal next to a declared placeholder", () => {
		const result = substituteSkillArguments("value=$unknown issue=$issue", "42", ["issue"]);
		assert.equal(result?.body, "value=$unknown issue=42");
	});

	it("appends ARGUMENTS when no placeholder received an argument", () => {
		const result = substituteSkillArguments("Fix issue $1", "42", []);
		assert.equal(result?.body, "Fix issue $1\n\nARGUMENTS: 42");
		assert.equal(result?.receivedArgument, false);
	});

	it("does not append ARGUMENTS when a placeholder received an argument", () => {
		const result = substituteSkillArguments("Fix issue $0", "42", []);
		assert.equal(result?.body, "Fix issue 42");
	});

	it("inserts argument values literally", () => {
		const result = substituteSkillArguments("value=$0", "$ARGUMENTS", []);
		assert.equal(result?.body, "value=$ARGUMENTS");
	});
});

describe("buildSkillBlock", () => {
	it("matches the layout Pi uses for expanded skills", () => {
		const block = buildSkillBlock(metadata({ body: "Body" }), "Body");
		assert.equal(
			block,
			'<skill name="demo" location="/skills/demo/SKILL.md">\nReferences are relative to /skills/demo.\n\nBody\n</skill>',
		);
	});
});

describe("expandSkillInvocation", () => {
	const skills = new Map<string, SkillArgumentMetadata>([
		[
			"demo",
			metadata({
				body: "Issue $0 on $branch",
				argumentNames: ["issue", "branch"],
			}),
		],
	]);

	it("expands a skill invocation", () => {
		const expanded = expandSkillInvocation("/skill:demo 42 main", skills);
		assert.equal(
			expanded,
			'<skill name="demo" location="/skills/demo/SKILL.md">\nReferences are relative to /skills/demo.\n\nIssue 42 on main\n</skill>',
		);
	});

	it("returns null for an unknown skill", () => {
		assert.equal(expandSkillInvocation("/skill:unknown 42", skills), null);
	});

	it("returns null for a skill without placeholders", () => {
		const plain = new Map([["plain", metadata()]]);
		assert.equal(expandSkillInvocation("/skill:plain 42", plain), null);
	});

	it("returns null for text that is not a skill command", () => {
		assert.equal(expandSkillInvocation("hello world", skills), null);
		assert.equal(expandSkillInvocation("/other:demo 42", skills), null);
	});

	it("keeps an indexed placeholder literal and empties a named placeholder without arguments", () => {
		const expanded = expandSkillInvocation("/skill:demo", skills);
		assert.equal(
			expanded,
			'<skill name="demo" location="/skills/demo/SKILL.md">\nReferences are relative to /skills/demo.\n\nIssue $0 on \n</skill>',
		);
	});
});

describe("hintForAutocompleteItem", () => {
	const skills = new Map<string, SkillArgumentMetadata>([
		["demo", metadata({ argumentHint: "[issue-number]" })],
		["plain", metadata()],
	]);

	it("returns the hint of a skill command", () => {
		assert.equal(hintForAutocompleteItem({ value: "skill:demo" }, skills), "[issue-number]");
	});

	it("returns the hint of an inline skill marker", () => {
		assert.equal(hintForAutocompleteItem({ value: "/skill:demo" }, skills), "[issue-number]");
		assert.equal(hintForAutocompleteItem({ value: "$demo" }, skills), "[issue-number]");
	});

	it("returns undefined for a skill without hint", () => {
		assert.equal(hintForAutocompleteItem({ value: "skill:plain" }, skills), undefined);
	});

	it("returns undefined for another command", () => {
		assert.equal(hintForAutocompleteItem({ value: "settings" }, skills), undefined);
	});
});

describe("insertHintAtCursor", () => {
	it("inserts the hint at the cursor and keeps the cursor in front of it", () => {
		const state = insertHintAtCursor(
			{ lines: ["/skill:demo "], cursorLine: 0, cursorCol: 12 },
			"[issue-number]",
		);

		assert.deepEqual(state.lines, ["/skill:demo [issue-number]"]);
		assert.equal(state.cursorCol, 12);
	});

	it("keeps the text behind the cursor", () => {
		const state = insertHintAtCursor(
			{ lines: ["/skill:demo tail"], cursorLine: 0, cursorCol: 12 },
			"[issue-number]",
		);

		assert.deepEqual(state.lines, ["/skill:demo [issue-number]tail"]);
	});

	it("keeps a hint that already stands at the cursor", () => {
		const state = { lines: ["/skill:demo [issue-number]"], cursorLine: 0, cursorCol: 12 };
		assert.equal(insertHintAtCursor(state, "[issue-number]"), state);
	});
});

describe("dimHintInLine", () => {
	const dim = (text: string) => `<dim>${text}</dim>`;

	it("dims the hint the line carries in one piece", () => {
		assert.equal(
			dimHintInLine("/skill:demo [issue-number]", "[issue-number]", dim),
			"/skill:demo <dim>[issue-number]</dim>",
		);
	});

	it("dims the rest of the hint when the cursor splits its first character", () => {
		assert.equal(
			dimHintInLine("/skill:demo \x1b[7m[\x1b[0missue-number]", "[issue-number]", dim),
			"/skill:demo \x1b[7m[\x1b[0m<dim>issue-number]</dim>",
		);
	});

	it("keeps a line without the hint", () => {
		assert.equal(dimHintInLine("/skill:demo", "[issue-number]", dim), "/skill:demo");
	});
});

describe("stripHintsFromText", () => {
	const skills = new Map<string, SkillArgumentMetadata>([
		["demo", metadata({ argumentHint: "[issue-number]" })],
		["plain", metadata()],
	]);

	it("removes the hint after a skill command", () => {
		assert.equal(stripHintsFromText("/skill:demo [issue-number] rest", skills), "/skill:demo  rest");
	});

	it("removes the hint after an inline skill marker", () => {
		assert.equal(stripHintsFromText("$demo [issue-number] rest", skills), "$demo  rest");
	});

	it("keeps a hint that does not follow a skill marker", () => {
		assert.equal(stripHintsFromText("plain [issue-number] text", skills), "plain [issue-number] text");
	});

	it("keeps a skill without hint untouched", () => {
		assert.equal(stripHintsFromText("/skill:plain args", skills), "/skill:plain args");
	});
});

describe("markerForCommandValue", () => {
	it("maps a skill command to its text form", () => {
		assert.equal(markerForCommandValue("skill:demo"), "/skill:demo");
		assert.equal(markerForCommandValue("/skill:demo"), "/skill:demo");
		assert.equal(markerForCommandValue("$demo"), "$demo");
		assert.equal(markerForCommandValue("settings"), undefined);
	});
});

describe("removeText", () => {
	it("removes every occurrence", () => {
		assert.equal(removeText("a [x] b [x]", "[x]"), "a  b ");
	});

	it("keeps the text when there is nothing to remove", () => {
		assert.equal(removeText("plain", "[x]"), "plain");
	});
});

describe("containsSkillMarker", () => {
	const skills = new Map<string, SkillArgumentMetadata>([
		["demo", metadata({ argumentHint: "[issue-number]" })],
		["demo-extra", metadata()],
	]);

	it("detects a skill command", () => {
		assert.equal(containsSkillMarker("/skill:demo args", skills), true);
	});

	it("detects an inline skill marker", () => {
		assert.equal(containsSkillMarker("use $demo now", skills), true);
	});

	it("does not detect a longer skill name", () => {
		assert.equal(containsSkillMarker("use $demo-extra now", skills), true);
	});

	it("does not detect a name prefix", () => {
		assert.equal(containsSkillMarker("use $demoted now", skills), false);
	});

	it("does not detect unrelated text", () => {
		assert.equal(containsSkillMarker("costs $9.99 today", skills), false);
	});
});
