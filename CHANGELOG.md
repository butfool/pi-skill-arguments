# Changelog

## [1.0.2] - 2026-12-02

- A skill whose directory is removed after Pi listed it, as an `spm` sync does, no longer crashes the completion list and the input handler with `ENOENT`. The command stays in Pi's list until resources reload; this package now drops it instead of reading the file it points at.
- The `argument-hint` grey placeholder of 1.0.1 is part of the repository again.

## [1.0.1] - 2026-11-23

- The argument hint renders as a grey placeholder, the way Claude Code draws it, while the command in front of it keeps the normal editor colour.

## [1.0.0] - 2026-11-22

First release.

- `argument-hint` frontmatter appears in the input line behind the command the completion inserted, for `/skill:name` and for the `$name` inline marker of `pi-inline-skills`.
- The hint is removed when the user types, when Backspace hits it, when the command is deleted, and before the message is sent.
- `arguments` frontmatter together with `$ARGUMENTS`, `$ARGUMENTS[N]`, `$N` and `$name` substitutes the arguments inside the skill body, with Claude Code's literal, empty-string and `ARGUMENTS:` fallback rules.
- Skill files are read again on every selection, so a removed skill or a removed `argument-hint` takes effect without reloading the session.
- Skills without placeholders, model-invoked skills, and messages from other extensions keep Pi's own behaviour.
