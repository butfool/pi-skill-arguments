/**
 * Claude Code compatible skill arguments for Pi.
 *
 * - `argument-hint` frontmatter shows the arguments of a skill in the input line. Selecting the
 *   command from the completion list inserts the hint behind it, the first character the user
 *   types replaces it, and it goes away together with the command it belongs to.
 * - `arguments` frontmatter together with the `$ARGUMENTS`, `$ARGUMENTS[N]`, `$N` and `$name`
 *   placeholders substitutes the arguments inside the skill body, the way Claude Code does.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import {
	parseFrontmatter,
	stripFrontmatter,
	CustomEditor,
	type ExtensionAPI,
	type InputEventResult,
	type SlashCommandInfo,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import {
	containsSkillMarker,
	dimHintInLine,
	expandSkillInvocation,
	hintForAutocompleteItem,
	insertHintAtCursor,
	markerForCommandValue,
	removeText,
	SKILL_COMMAND_PREFIX,
	stripHintsFromText,
	type SkillArgumentMetadata,
} from "./skill-arguments.ts";

/** Backspace, the editor deletes one character backward. */
const BACKSPACE = new Set(["\x7f", "\b"]);
/** Keys that delete backward: ctrl+w, alt+backspace, ctrl+u. */
const BACKWARD_DELETE = new Set(["\x17", "\x1b\x7f", "\x15"]);
/** Keys that delete forward: delete, ctrl+d, alt+d, alt+delete, ctrl+k. */
const FORWARD_DELETE = new Set(["\x1b[3~", "\x04", "\x1bd", "\x1b\x1b[3~", "\x0b"]);

/** The hint the extension inserted into the editor and the command it belongs to. */
export interface InsertedHint {
	hint: string;
	marker: string;
}

/**
 * Read the `arguments` frontmatter field, which accepts a list or a space separated string.
 */
function parseArgumentNames(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value.filter((entry): entry is string => typeof entry === "string");
	}
	if (typeof value === "string") {
		return value.split(/\s+/).filter(Boolean);
	}
	return [];
}

/**
 * Collect the metadata of every skill Pi knows about.
 *
 * Pi reports the skills it found when it loaded resources. A skill removed since then, by an
 * `spm` sync or by deleting its directory, keeps its command in that list while the file the
 * command points at is gone. Such a command no longer names a skill: it gets no argument hint,
 * and its invocation is left to Pi, which reports the unreadable file itself.
 */
export function collectSkillMetadata(commands: SlashCommandInfo[]): Map<string, SkillArgumentMetadata> {
	const collected = new Map<string, SkillArgumentMetadata>();

	for (const command of commands) {
		if (command.source !== "skill" || !command.name.startsWith(SKILL_COMMAND_PREFIX)) {
			continue;
		}

		const filePath = command.sourceInfo.path;
		if (!existsSync(filePath)) {
			continue;
		}

		const name = command.name.slice(SKILL_COMMAND_PREFIX.length);
		const baseDir = command.sourceInfo.baseDir ?? dirname(filePath);
		const content = readFileSync(filePath, "utf-8");
		const { frontmatter } = parseFrontmatter<Record<string, unknown>>(content);
		const argumentHint = frontmatter["argument-hint"];

		collected.set(name, {
			name,
			filePath,
			baseDir,
			body: stripFrontmatter(content).trim(),
			argumentHint:
				typeof argumentHint === "string" && argumentHint.trim() !== "" ? argumentHint.trim() : undefined,
			argumentNames: parseArgumentNames(frontmatter.arguments),
		});
	}

	return collected;
}

/**
 * Wrap an autocomplete provider so that selecting a skill command inserts its argument hint
 * into the input line. The completion list keeps the plain command name.
 */
export function createSkillHintProvider(
	current: AutocompleteProvider,
	getSkills: () => Map<string, SkillArgumentMetadata>,
	onInsert?: (inserted: InsertedHint) => void,
): AutocompleteProvider {
	return {
		...(current.triggerCharacters ? { triggerCharacters: current.triggerCharacters } : {}),
		async getSuggestions(lines, cursorLine, cursorCol, options) {
			return current.getSuggestions(lines, cursorLine, cursorCol, options);
		},
		applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
			const state = current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
			const hint = hintForAutocompleteItem(item, getSkills());
			const marker = markerForCommandValue(item.value);
			if (!hint || !marker) {
				return state;
			}
			const next = insertHintAtCursor(state, hint);
			if (next !== state) {
				onInsert?.({ hint, marker });
			}
			return next;
		},
		shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
			return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
		},
	};
}

/**
 * True for a key that types a character into the editor.
 */
function isPrintableKey(data: string): boolean {
	if (data.length === 0 || data.startsWith("\x1b")) {
		return false;
	}
	return !/[\x00-\x08\x0e-\x1f\x7f]/.test(data);
}

function isEnterKey(data: string): boolean {
	return data === "\r" || data === "\n";
}

/**
 * True for a key that deletes text. The hint is removed before such a key applies, so that
 * the deletion hits the command and never leaves the hint behind.
 */
function isDeletionKey(data: string): boolean {
	return BACKSPACE.has(data) || BACKWARD_DELETE.has(data) || FORWARD_DELETE.has(data);
}

export default function (pi: ExtensionAPI) {
	let skills = new Map<string, SkillArgumentMetadata>();
	let inserted: InsertedHint | undefined;

	const collectSkills = (): Map<string, SkillArgumentMetadata> => collectSkillMetadata(pi.getCommands());

	pi.on("session_start", (_event, ctx) => {
		skills = collectSkills();
		inserted = undefined;

		// The hint is ordinary text in the editor, so it has to go away before the editor
		// handles any key. The handler runs before the editor receives the key and the
		// editor redraws while handling it.
		ctx.ui.onTerminalInput((data) => {
			if (!inserted) {
				return undefined;
			}

			const { hint, marker } = inserted;
			const text = ctx.ui.getEditorText();

			// The command is gone, so the hint goes with it.
			if (!text.includes(marker)) {
				inserted = undefined;
				const cleaned = removeText(text, hint);
				if (cleaned !== text) {
					ctx.ui.setEditorText(cleaned);
				}
				return undefined;
			}

			// The user edited the text around the hint: leave it to them, and to the expansion,
			// which strips leftovers before the message is sent.
			if (!text.endsWith(hint)) {
				inserted = undefined;
				return undefined;
			}

			if (BACKSPACE.has(data)) {
				// Pad with a space and let the editor delete it, so the editor redraws.
				inserted = undefined;
				ctx.ui.setEditorText(`${text.slice(0, -hint.length)} `);
				return undefined;
			}

			if (isEnterKey(data) || isPrintableKey(data) || isDeletionKey(data)) {
				inserted = undefined;
				ctx.ui.setEditorText(text.slice(0, -hint.length));
			}
			return undefined;
		});

		// The hint reads as a grey placeholder, the way Claude Code draws it, while the
		// command in front of it keeps the normal editor colour.
		ctx.ui.setEditorComponent((tui, theme, keybindings) => {
			class HintEditor extends CustomEditor {
				override render(width: number): string[] {
					const lines = super.render(width);
					const hint = inserted?.hint;
					if (!hint) {
						return lines;
					}
					return lines.map((line) =>
						dimHintInLine(line, hint, (text) => ctx.ui.theme.fg("dim", text)),
					);
				}
			}
			return new HintEditor(tui, theme, keybindings);
		});
	});

	// The provider is registered here and not on session_start, so that it becomes the
	// outermost provider. Extensions that ship as a package register their own provider
	// during session_start and would otherwise answer the skill completion on their own.
	pi.on("resources_discover", async (_event, ctx) => {
		skills = collectSkills();
		ctx.ui.addAutocompleteProvider((current) =>
			createSkillHintProvider(
				current,
				// Read the skill files again on every selection, so that a removed skill or a
				// removed `argument-hint` stops producing a hint without reloading the session.
				() => (skills = collectSkills()),
				(hint) => {
					inserted = hint;
				},
			),
		);
		return undefined;
	});

	pi.on("input", async (event): Promise<InputEventResult> => {
		if (event.source === "extension") {
			return { action: "continue" };
		}
		if (!containsSkillMarker(event.text, skills)) {
			return { action: "continue" };
		}

		// Re-read the skill files so that edits take effect without reloading the session.
		skills = collectSkills();
		let text = stripHintsFromText(event.text, skills);
		if (inserted) {
			text = removeText(text, inserted.hint);
			inserted = undefined;
		}

		const expanded = expandSkillInvocation(text, skills);
		if (expanded) {
			return { action: "transform", text: expanded };
		}
		return text === event.text ? { action: "continue" } : { action: "transform", text };
	});
}
