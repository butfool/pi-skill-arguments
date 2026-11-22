# Changelog

## [1.0.0] - 2026-11-22

First release.

- `argument-hint` frontmatter appears in the input line behind the command the completion inserted, for `/skill:name` and for the `$name` inline marker of `pi-inline-skills`.
- The hint is removed when the user types, when Backspace hits it, when the command is deleted, and before the message is sent.
- `arguments` frontmatter together with `$ARGUMENTS`, `$ARGUMENTS[N]`, `$N` and `$name` substitutes the arguments inside the skill body, with Claude Code's literal, empty-string and `ARGUMENTS:` fallback rules.
- Skill files are read again on every selection, so a removed skill or a removed `argument-hint` takes effect without reloading the session.
- Skills without placeholders, model-invoked skills, and messages from other extensions keep Pi's own behaviour.
