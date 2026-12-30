# Better README

Better README helps maintainers and their coding agents write the README, CONTRIBUTING, and `AGENTS.md` files of a repository. It provides rules, a checker, and an agent skill.

These files have four readers: users, developers, contributors, and coding agents.

Start with the [writing guide](./guide/readme.md) or the [minimal outline](./templates/minimal-readme.md). To share your review, use the [versioned checklist and local badge](./editions/0.2.0/README.md).

| You want to | Start here |
| --- | --- |
| Make a first contribution | [Our guidelines](./CONTRIBUTING.md) |
| Write guidelines, issues or pull requests | [Contribution guide](./guide/contributions.md) |
| Upgrade or explain a release | [Changes](./CHANGELOG.md) and [migration guide](./guide/releases.md) |
| Catch a regression in a proposed change | [Compare two commits](./guide/comparison.md) and [read the evaluation](./guide/evaluation.md) |
| Check command examples | [Command inventories and their limits](./guide/commands.md) |
| Organize guides, translations or instructions | [Documentation map and file selection](./guide/organization.md) |

The project provides:

- [`RULES.md`](./RULES.md): 59 rules a script checks, and 37 rules to review by hand
- [`bin/betterreadme.mjs`](./bin/betterreadme.mjs): the checker, which reports each finding with a file and a line
- [`SKILL.md`](./SKILL.md): an [agent skill](https://agentskills.io/) to audit, fix, or write these files
- [`templates/`](./templates/) with writing outlines, issue and pull request forms, and release templates

## Status

Better README is at version 0.7.0. It has no package on a registry: clone [its repository](https://github.com/davlgd/better-readme) to use it.

The checker is read-only. The [test workflow](./.github/workflows/test.yml) runs the suite and checks this repository.

## What it adds, and what it doesn't

A handful of checked rules compare the documentation with the repository, which Markdown linters don't do:

- Options match the selected command inventory when a project supplies one
- A documented task exists in its manifest
- A path written in the text exists
- The license named is the license held
- A paragraph isn't copied between files

About fifteen more tell whether the files a reader looks up exist, with the expected sections. The reviewed rules are the other half: questions for what only a reader can judge, with the evidence each answer needs.

The other checked rules overlap with tools that do more:

- [markdownlint](https://github.com/DavidAnson/markdownlint) for the syntax
- [lychee](https://lychee.cli.rs/) for the links and the anchors
- [Vale](https://vale.sh/) for the style
- [agnix](https://github.com/agent-sh/agnix) and [skillsaw](https://github.com/stbenjam/skillsaw) for agent files

They're here so that one command gives a first answer without a toolchain. Keep these tools when a project has them. [`RULES.md`](./RULES.md#out-of-scope) lists what Better README leaves to them.

The checker reads the form of a command and never runs it. It can't tell whether a sentence is true. A pass means no active finding reached the selected threshold. Review the content separately.

On ten repositories tried during the reviews, the rules that compare text and repository found little. Most findings were about missing files and sections.

## Requirements

The checker needs [Node.js](https://nodejs.org/) 22 or later, and no dependency.

It calls Git, when the repository uses it, to list files, identify committed or ignored paths and read selected revisions. It turns off the hooks and the file monitor of the repository for these calls.

## Installation

Clone the repository:

```bash
git clone https://github.com/davlgd/better-readme.git
cd better-readme
```

## Usage

Run the checker from this folder. With a dot, it checks Better README itself:

```bash
node bin/betterreadme.mjs .
```

Look for zero errors and zero warnings in the final summary. This run reads the README, CONTRIBUTING, `AGENTS.md`, `SKILL.md`, the changelog, the guides, the edition documents and the submission templates. It leaves out `RULES.md`, the outlines, and `research/`, which quote what the rules forbid.

Replace the dot with the path of another repository to check it. The checker prints the findings by file, with their line, their level, and their rule. For example, for a repository with three problems:

```text
CONTRIBUTING.md
   12  error    `npm run check` runs "check", which package.json doesn't declare  consistency/commands-exist

README.md
    9  warning  Remove the `$` prompt so the block can be pasted and run, and move any output to a separate `text` block  code/no-prompt
   31  error    `./docs/setup.md` targets a file that doesn't exist: check the path and its letter case  links/relative-exists

Checked README.md, CONTRIBUTING.md, AGENTS.md: 2 error(s), 1 warning(s), 0 info(s)
```

The checker reads the README, the CONTRIBUTING file, and the agent instruction files of the repository. [`RULES.md`](./RULES.md#agent-instruction-files) lists these files, in the root, in subfolders, and in the rule folders of each tool.

The checker never:

- Changes a file
- Uses the network
- Runs a command that the repository documents or defines

A first run on an existing repository reports what it lacks before what's wrong in its text: a CONTRIBUTING file, a security policy. Decide once which of these the project wants, and turn the others off in the [configuration](#configuration).

### Options

| Option | Effect |
| --- | --- |
| `--format json` | Prints a JSON report on the standard output, for scripts and agents |
| `--fail-on warning` | Sets the lowest level that fails the run: `error`, the default, `warning`, or `info` |
| `--base HEAD^` | Checks two local commits with one policy. Run at the repository root. |
| `--head HEAD` | Selects the second commit for `--base`. Defaults to `HEAD`. |
| `--only-new` | With `--base`, fails on new occurrences at the chosen level, including suppressed copies. |
| `--explain` | Shows selected files, exclusions, limitations, inventories and command checks. JSON always includes them. |
| `--draft change.md` | Adds a local Markdown issue or pull request draft, relative to the checked directory. Repeat for more drafts. |
| `--config ci.json` | Reads the configuration from this file, relative to the current folder |
| `--list-rules` | Prints every checked rule with its default level |
| `--edition 0.2.0` | Selects the bundled README checklist, available with `--list-rules --format json`. Other editions are rejected offline. |
| `--version` | Prints the version |

Without `--config`, the checker reads the `.betterreadme.json` of the checked repository. Keep it in a regular file. To use a shared configuration, give its path explicitly. With `--format json`, `--list-rules` also prints the reviewed rules, the options and the edition checklist.

The exit code describes the selected check.

- `0` means the check passed at the requested level.
- `1` means a finding reached that level. The default check counts active findings. With `--only-new`, only new occurrences count, including suppressed ones. Existing errors can remain even when this check passes.
- `2` means an invalid invocation or configuration, an unavailable comparison, a Git timeout or an internal failure.

For a new-only check, read `comparison.changes` and `comparison.gate`. The ordinary `findings` list includes existing findings and leaves out suppressed occurrences.

For a full continuous integration check, use `--fail-on warning` without `--only-new` to fail on any active warning or error, including existing ones. Read `unavailable` in JSON even after exit code 0. That code gives no assurance about files the checker could not read. For each requested version comparison, check `histories[].current.status` too. Both `source-unavailable` and `unknown-first-release` leave it undecided.

For each group with a requested version, check `selection.groups[].status` too. Both `mismatch` and `unavailable` leave task and inline path checks open. Review empty groups, `selection.skippedPaths` and `selection.unmatchedExclusions` before trusting the coverage. Inspect `interfaces[].status` for unavailable command inventories and `interfaceChecks` for skipped examples.

The JSON report identifies the format with `formatVersion` and the checker with `version`. Its `review` field names the edition, scope and selected README. The status stays `unassessed` because the decision belongs to a reviewer. Use `--list-rules --format json` for the checklist.

For a pull request, [compare two local commits](./guide/comparison.md). Changed scripts can break instructions in unchanged guides. Keep the checker separate from the revisions being reviewed. Look for lost evidence before relying on a passing gate.

See [task evidence](./RULES.md#consistency-with-the-repository) in `taskChecks` for skipped tasks and their reasons.

The report also lists the files read, the findings and their counts by level. Each finding has a `rule`, a `level`, a `file`, a `line`, and a `message`. A finding about a missing file names the file to create, with line 1.

### Use it from a coding agent

The repository is an agent skill named `better-readme`. Its [`SKILL.md`](./SKILL.md) tells an agent how to:

- Investigate a repository
- Write its entry documents
- Audit them with the checker
- Review what a script can't decide

Link the folder into the skills folder of the agent, under the name of the skill. A clone already has this name.

For Claude Code:

```bash
mkdir -p "$HOME/.claude/skills" && ln -sfn "$PWD" "$HOME/.claude/skills/better-readme"
```

For Codex, which reads the skills of `~/.agents/skills/`:

```bash
mkdir -p "$HOME/.agents/skills" && ln -sfn "$PWD" "$HOME/.agents/skills/better-readme"
```

Then ask the agent to audit or write the README of a project. An agent without skills can follow [`RULES.md`](./RULES.md) and run the checker itself. Other agents aren't documented here.

One agent tried the skill on two repositories, twice:

- Most of what it wrote came from reading the code, not from the skill
- The reviewed rules found the errors the checker couldn't
- `review/accuracy` confirmed few commands when the agent wasn't allowed to run them

## Configuration

A `.betterreadme.json` file at the root of the checked repository configures the checker with these keys.

- `rules`: the level of a rule, or `off`
- `options`: the thresholds
- `include` lists other files to check
- `groups` selects [documentation by component, language or version](./guide/organization.md#select-a-set-of-documents). It requires version 0.5.0 or later
- `interfaces` binds [local command data](./guide/commands.md) to examples. It requires version 0.6.0 or later
- `documents` assigns roles to selected files, including [templates and drafts](./guide/contributions.md#check-a-draft-offline) and [histories and archives](./guide/releases.md#check-a-history). Templates and drafts require version 0.3.0 or later. Histories and archives require 0.4.0 or later

```json
{
  "rules": {
    "structure/line-wrap": "off",
    "agents/size": "error"
  },
  "options": {
    "maxAgentLines": 150
  },
  "include": ["docs/contributing"]
}
```

The checker rejects a configuration that holds:

- An unknown key other than `$schema`
- An unknown rule, or a value of the wrong type
- An `include` path that doesn't exist in the repository, or is a symbolic link
- A missing, repeated or linked `documents` path, or a file with a reserved role such as the README
- A missing group path or a document assigned to two groups
- An invalid `interfaces` binding, a repeated command or alias in the same group, or more than 64 bindings

Keep the default configuration in a regular file. Configuration files can be up to 1 MiB.

Automatic discovery can follow up to 16 symbolic links inside the repository for entry documents, manifests and licenses. The report lists paths it cannot read under `unavailable` in JSON or as “Unavailable local source” in text. A refused source leaves its presence unverified. A dangling link inside the repository has a missing target. Explicit document selections keep stricter path rules.

For file tasks, the checker visits at most 128 folders per task root, counting the root. Folders beyond the limit also appear in `unavailable`.

Linked instruction folders use the files listed under their real path. If discovery finds no matching files in a linked folder, the report lists that folder as unavailable. Check the real folder explicitly to include ignored instructions. It retains the root task context.

A link to a folder inside a rules directory is reported as unavailable. Discovery checks for unreadable folders and nested links up to eight levels deep within each rules directory. After 256 folders or 10,000 entries it reports the remaining inspection gap. These probes do not expand the file selection.

Ignored files can escape discovery without a report, even in a rules directory. Without Git, so can files nested under more than four folders or inside `build`, `dist`, `out`, `target`, `vendor`, `third_party` or `node_modules`. Name each file in `include` to check it.

### Check other files

`include` lists Markdown files or folders. The checker descends up to four levels below each named folder and skips symbolic links. Use [groups](./guide/organization.md#check-the-coverage) for deeper trees or a specific working directory. Check the selection with `--explain`.

These files get the rules about structure, code blocks, links, consistency, secrets, hidden characters, and style. A comment addressed to an agent is reported there too.

The names `SKILL.md`, `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md` and `GEMINI.md` get instruction checks such as `security/unsafe-instruction`, regardless of case when selected. Matching files in the [instruction folders](./RULES.md#agent-instruction-files) keep these checks when included explicitly, even when ignored by Git.

### Thresholds

| Option | Default | Meaning |
| --- | --- | --- |
| `maxAgentLines` | `200` | Lines an agent instruction file can hold |
| `maxCallouts` | `2` | Callouts, such as `> [!NOTE]`, a file can hold |
| `maxEmphasis` | `3` | Words in capitals, such as `IMPORTANT`, an agent instruction file can hold |
| `maxHeadingLength` | `60` | Characters a heading can hold |
| `maxParagraphWords` | `80` | Words a paragraph can hold |
| `maxReadmeLines` | `500` | Lines a README can hold |
| `maxSentenceWords` | `25` | Words a sentence can hold |
| `minDescriptionWords` | `5` | Words the description under the README title needs |
| `wrap` | `none` | `none` keeps a paragraph on one line, `any` accepts wrapped prose |

### Silence a rule

A comment silences a rule where the text is right as it stands.

It applies to the next line, to a range, or to the whole file:

```markdown
<!-- betterreadme-disable-next-line style/time-bound -->
The API is currently in beta.

<!-- betterreadme-disable code/no-placeholder -->
<!-- betterreadme-enable code/no-placeholder -->

<!-- betterreadme-disable-file structure/line-wrap -->
```

Three limits apply:

- Without a rule name, a comment silences every rule it can, errors included: name the rules
- A comment that names an unknown rule, or uses another word than these four, is an error
- A comment can't silence a `security/` rule: only the configuration turns one off

## How the rules were built

The rules draw on about 105 sources:

- Specifications
- Platform documentation
- Empirical studies
- Policies of open source projects

The notes in [`research/`](./research/) summarize them.

Several rounds of adversarial reviews then tested the rules, the checker, and the facts.

## Support

Keep sensitive details out of public issues. If you need a private contact, open an issue asking only how to reach the maintainer. Leave out the problem, affected systems and attachments.

Use [issues](https://github.com/davlgd/better-readme/issues) for public [questions](./templates/issue-question.md), [bug reports](./templates/issue-bug.md) and [requests](./templates/issue-feature.md).

## Contributing

Read the [contributing guidelines](./CONTRIBUTING.md) before you change a rule or the checker. Coding agents follow [AGENTS.md](./AGENTS.md).

## License

Better README is available under the [Apache License 2.0](./LICENSE).
