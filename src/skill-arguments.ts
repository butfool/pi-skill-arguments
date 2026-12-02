/**
 * Claude Code compatible skill argument handling.
 *
 * This module stays free of Pi imports so it can be unit tested with `node --test`.
 */

/** Prefix Pi uses for skill commands: `/skill:<name>`. */
export const SKILL_COMMAND_PREFIX = "skill:";

export interface SkillArgumentMetadata {
	/** Skill name as declared in SKILL.md frontmatter (or the directory name). */
	name: string;
	/** Absolute path of the SKILL.md file. */
	filePath: string;
	/** Directory that contains the SKILL.md file. */
	baseDir: string;
	/** Skill body without frontmatter. */
	body: string;
	/** Value of the `argument-hint` frontmatter field. */
	argumentHint?: string | undefined;
	/** Names declared through the `arguments` frontmatter field. */
	argumentNames: string[];
}

/** Editor state as the autocomplete provider receives and returns it. */
export interface EditorState {
	lines: string[];
	cursorLine: number;
	cursorCol: number;
}

export interface SkillArgumentSubstitution {
	/** Skill body with every placeholder replaced. */
	body: string;
	/** True when a placeholder consumed one of the passed arguments. */
	receivedArgument: boolean;
}

/**
 * Split a command argument string into positional arguments.
 *
 * Quotes only open at the start of an argument, so apostrophes inside words stay literal.
 * A backslash before the quote character keeps that character as text.
 * An unclosed quote stays literal.
 */
export function splitArguments(argsString: string): string[] {
	const args: string[] = [];
	let index = 0;

	while (index < argsString.length) {
		while (index < argsString.length && /\s/.test(argsString[index] ?? "")) {
			index++;
		}
		if (index >= argsString.length) {
			break;
		}

		const quote = argsString[index];
		if (quote === '"' || quote === "'") {
			index++;
			let value = "";
			let closed = false;
			while (index < argsString.length) {
				const char = argsString[index];
				if (char === "\\" && argsString[index + 1] === quote) {
					value += quote;
					index += 2;
					continue;
				}
				if (char === quote) {
					closed = true;
					index++;
					break;
				}
				value += char;
				index++;
			}
			args.push(closed ? value : `${quote}${value}`);
			continue;
		}

		let value = "";
		while (index < argsString.length && !/\s/.test(argsString[index] ?? "")) {
			value += argsString[index];
			index++;
		}
		args.push(value);
	}

	return args;
}

/**
 * Replace the Claude Code placeholders inside a skill body.
 *
 * - `$ARGUMENTS` expands to the argument string exactly as typed.
 * - `$ARGUMENTS[N]` and `$N` expand to the argument at the 0-based position N.
 *   A position without an argument keeps the placeholder literal.
 * - `$name` expands to the argument at the position of `name` in the `arguments` list,
 *   or to an empty string when that position has no argument.
 * - A placeholder that is not declared stays literal.
 *
 * Returns null when the body contains no placeholder at all, so the caller can leave the
 * skill invocation to Pi's own expansion.
 */
export function substituteSkillArguments(
	body: string,
	rawArguments: string,
	argumentNames: string[],
): SkillArgumentSubstitution | null {
	const args = splitArguments(rawArguments);
	let hasPlaceholder = false;
	let receivedArgument = false;

	const substituted = body.replace(
		/\$ARGUMENTS(?:\[(\d+)\])?|\$(\d+)|\$([A-Za-z_][A-Za-z0-9_-]*)/g,
		(match, bracketIndex: string | undefined, plainIndex: string | undefined, name: string | undefined) => {
			if (match === "$ARGUMENTS") {
				hasPlaceholder = true;
				if (rawArguments.length > 0) {
					receivedArgument = true;
				}
				return rawArguments;
			}

			if (bracketIndex !== undefined) {
				hasPlaceholder = true;
				const value = args[Number(bracketIndex)];
				if (value === undefined) {
					return match;
				}
				receivedArgument = true;
				return value;
			}

			if (plainIndex !== undefined) {
				hasPlaceholder = true;
				const value = args[Number(plainIndex)];
				if (value === undefined) {
					return match;
				}
				receivedArgument = true;
				return value;
			}

			const position = argumentNames.indexOf(name ?? "");
			if (position === -1) {
				return match;
			}
			hasPlaceholder = true;
			receivedArgument = true;
			return args[position] ?? "";
		},
	);

	if (!hasPlaceholder) {
		return null;
	}

	// Claude Code appends the raw arguments when no placeholder received one of them.
	const bodyWithFallback =
		rawArguments.length > 0 && !receivedArgument ? `${substituted}\n\nARGUMENTS: ${rawArguments}` : substituted;

	return { body: bodyWithFallback, receivedArgument };
}

/**
 * Build the skill block Pi sends to the model. The layout matches Pi's own expansion so
 * that skills expanded by this extension look identical to natively expanded skills.
 */
export function buildSkillBlock(metadata: SkillArgumentMetadata, body: string): string {
	return `<skill name="${metadata.name}" location="${metadata.filePath}">\nReferences are relative to ${metadata.baseDir}.\n\n${body}\n</skill>`;
}

/**
 * Expand a `/skill:<name> <arguments>` invocation with Claude Code placeholder semantics.
 *
 * Returns null when the text is not a skill invocation, when the skill is unknown, or when
 * the skill body has no placeholder. In those cases Pi expands the invocation itself.
 */
export function expandSkillInvocation(
	text: string,
	skills: Map<string, SkillArgumentMetadata>,
): string | null {
	if (!text.startsWith("/")) {
		return null;
	}

	const commandText = text.slice(1);
	const spaceIndex = commandText.indexOf(" ");
	const commandName = spaceIndex === -1 ? commandText : commandText.slice(0, spaceIndex);
	if (!commandName.startsWith(SKILL_COMMAND_PREFIX)) {
		return null;
	}

	const skillName = commandName.slice(SKILL_COMMAND_PREFIX.length);
	const rawArguments = spaceIndex === -1 ? "" : commandText.slice(spaceIndex + 1).trim();

	const metadata = skills.get(skillName);
	if (!metadata) {
		return null;
	}

	const substitution = substituteSkillArguments(metadata.body, rawArguments, metadata.argumentNames);
	if (!substitution) {
		return null;
	}

	return buildSkillBlock(metadata, substitution.body);
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The skill name a completion item points to.
 * Covered forms: `skill:demo`, `/skill:demo` and the inline marker `$demo`.
 */
export function skillNameFromCommandValue(value: string): string | undefined {
	let command = value;
	if (command.startsWith("/")) {
		command = command.slice(1);
	}
	if (command.startsWith("$")) {
		const name = command.slice(1);
		return /^[a-z0-9-]+$/.test(name) ? name : undefined;
	}
	if (command.startsWith(SKILL_COMMAND_PREFIX)) {
		return command.slice(SKILL_COMMAND_PREFIX.length);
	}
	return undefined;
}

/**
 * The argument hint of the skill a completion item points to.
 */
export function hintForAutocompleteItem(
	item: { value: string },
	skills: Map<string, SkillArgumentMetadata>,
): string | undefined {
	const name = skillNameFromCommandValue(item.value);
	if (!name) {
		return undefined;
	}
	return skills.get(name)?.argumentHint;
}

/**
 * Insert the argument hint at the cursor. The cursor stays in front of the hint, so the
 * first character the user types lands where the hint starts.
 *
 * Returns the given state unchanged when the hint already stands at the cursor, so stacked
 * providers cannot insert it twice.
 */
export function insertHintAtCursor(state: EditorState, hint: string): EditorState {
	const line = state.lines[state.cursorLine] ?? "";
	if (line.slice(state.cursorCol).startsWith(hint)) {
		return state;
	}
	const lines = [...state.lines];
	lines[state.cursorLine] = `${line.slice(0, state.cursorCol)}${hint}${line.slice(state.cursorCol)}`;
	return { lines, cursorLine: state.cursorLine, cursorCol: state.cursorCol };
}

/**
 * Remove the argument hint that directly follows a skill marker.
 * The hint is real text in the editor, it has to disappear before the message is sent.
 */
export function stripHintsFromText(text: string, skills: Map<string, SkillArgumentMetadata>): string {
	let result = text;
	for (const metadata of skills.values()) {
		if (!metadata.argumentHint) {
			continue;
		}
		const name = escapeRegExp(metadata.name);
		const hint = escapeRegExp(metadata.argumentHint);
		const pattern = new RegExp(`((?:/skill:|\\$)${name})([ \\t]*)${hint}`, "g");
		result = result.replace(pattern, "$1$2");
	}
	return result;
}

/**
 * The command text a hint belongs to.
 * `skill:demo` becomes `/skill:demo`, the inline marker stays as it is.
 */
export function markerForCommandValue(value: string): string | undefined {
	if (value.startsWith("$")) {
		return value;
	}
	if (value.startsWith("/skill:")) {
		return value;
	}
	if (value.startsWith(SKILL_COMMAND_PREFIX)) {
		return `/${value}`;
	}
	return undefined;
}

/**
 * Remove every occurrence of the given text.
 */
export function removeText(text: string, needle: string): string {
	if (needle === "") {
		return text;
	}
	return text.split(needle).join("");
}

/**
 * Style the argument hint that sits at the end of an editor line, so it reads as a grey
 * placeholder instead of as typed text.
 *
 * The editor draws a cursor block over the first character of the hint, which splits the hint
 * in the rendered line, so the rest of the hint is styled on its own.
 */
export function dimHintInLine(line: string, hint: string, dim: (text: string) => string): string {
	if (line.includes(hint)) {
		return line.replace(hint, dim(hint));
	}

	const rest = hint.slice(1);
	if (rest.length > 0 && line.includes(rest)) {
		return line.replace(rest, dim(rest));
	}

	return line;
}

/**
 * True when the text mentions a skill through `/skill:<name>` or `$<name>`.
 */
export function containsSkillMarker(text: string, skills: Map<string, SkillArgumentMetadata>): boolean {
	if (text.includes(`/${SKILL_COMMAND_PREFIX}`)) {
		return true;
	}
	for (const name of skills.keys()) {
		const marker = `$${name}`;
		let index = text.indexOf(marker);
		while (index !== -1) {
			const next = text[index + marker.length];
			if (next === undefined || !/[\w-]/.test(next)) {
				return true;
			}
			index = text.indexOf(marker, index + 1);
		}
	}
	return false;
}
