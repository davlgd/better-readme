# Explain a release to the people upgrading

A reader on the previous release has three decisions. Is the change relevant? Can I upgrade safely? How will I know it worked? Put any irreversible step before the instruction that causes it.

## Choose where the answer belongs

| Document | What readers need | What to keep elsewhere |
| --- | --- | --- |
| [Changelog](../templates/changelog.md) | Changes in behavior, fixes, deprecations, removals and any required action for each release | A complete list of commits |
| [Release notes](../templates/release-notes.md) | Reasons to upgrade or wait, risks and the first check | A second copy of the full history |
| [Migration](../templates/migration.md) | Prerequisites, before and after, safe order, validation and recovery | Unrelated features |

A small project can keep all three in one entry. Describe the affected reader first. Turn “Refactor argument parsing” into “Scripts that pass a relative path now resolve it from the settings file. Use an absolute path to keep the previous destination.”

Group changes by effect. Keep pending work under an unreleased heading. At publication, confirm the identifier, date and availability for each platform. Link the comparison with the previous release on the same line of support. A backport can have a newer date than a feature release. Give prerelease testers an explicit route back to a supported build.

## Work through a removal

This fictional example changes the spelling of an output option. The output format stays the same.

**Changelog for 4.2**

> The export command accepts `--output`. The previous spelling `--out` still works with a warning. Switch automated jobs before 4.4. Older clients only accept the previous spelling.

**Release notes for 4.4**

> Export jobs using `--out` stop with a usage error before writing. Upgrade shared runners to 4.2 or 4.3, update the jobs and verify them before moving to 4.4. A mixed fleet with clients below 4.2 needs separate job definitions.

**Migration**

1. Inventory clients and saved jobs. Keep a copy of the working job. In a scratch folder, use a sample index containing two public records. Record the header and the two rows from the working export. A successful export creates a file.
2. Locate the old invocation in scripts. This example is historical.

   ```text
   indexer export --out report.csv
   ```

3. On a client that accepts both spellings, try the replacement with a new filename.

   ```bash
   indexer export --output candidate.csv
   ```

4. Compare the header and both data rows with the saved export. Repeat on 4.4. Check for a successful exit and the absence of the old warning. Test the actual scheduled job before removing the old client.
5. On failure, stop the rollout. Restore the saved job on a compatible client. After removal, reverting the script alone leaves the option unavailable. If a data format also changed, establish a separate recovery procedure first.

## Check a history

Add a selection in `.betterreadme.json`. Only `path` and `kind` are required. The following project also asserts that the first released entry matches the exact version in its manifest.

```json
{
  "documents": [
    { "kind": "history", "path": "changes.md", "versionSource": "package.json" },
    { "kind": "archive", "path": "upgrade/old-examples.md" }
  ]
}
```

Write one release per Markdown heading starting with `##`. Keep it under 2,000 characters. The checker reads these conventions.

```markdown
## Unreleased

## [2026-spring] - 2026-03-16

## [4.2-rc.2](./compare.md) (2026-03-12)

## v4.1
```

Use brackets for names that start with a letter. Bare identifiers start with a digit or a `v` or `V` followed by a digit. Use up to 96 letters or digits from the basic Latin alphabet, dots, underscores, plus signs and hyphens. Begin with a letter or digit.

Use a single pending section per file. The label `Unreleased` is reserved regardless of case. Other labels compare exactly, including case and prefixes. Dates are optional. A label can also use a reference link. Avoid HTML wrappers or complex nested links in headings.

For headings such as `## Client 4.3`, set `"headingPrefix": "Client"` on the history. Use a literal, case-sensitive prefix of 1 to 60 characters, without control characters or surrounding spaces. Follow it with a space in the heading. The checker still accepts an unprefixed `Unreleased`, including a linked label. Review a range covering several releases by hand. Two or more consecutive dots can denote a range, so identifiers containing them are left unrecognized.

By default, each file is independent. To check duplicates across files that split one timeline, give them the same `series` value, such as `"client-stable"`. Use 1 to 96 basic Latin letters, digits, dots, underscores or hyphens for the series, beginning with a letter or digit. Keep packages, separate support lines and translations in separate series.

The optional version comparison applies to the selected file alone. Use it only when the first release, including a prerelease, should equal the manifest version. Omit it for a development branch that advances the manifest early.

The `histories` section of the JSON report lists release lines, unrecognized headings and the comparison status. Use an exact file path to a regular `package.json` in the project, without symbolic links. A missing or unreadable source leaves the version unknown.

An unsupported level-two heading before the first recognized release prevents a conclusion. So does a heading at another level that looks like a version at the start, after an optional configured prefix, bracket or `v`. The checker allows for emphasis, code marks and a date here. Even an ordinary category starting with `v` or `V` and a digit, such as `### V8 engine upgrade`, can leave the comparison open.

Check the heading levels by hand as well. Without a configured prefix, `### Release 4.3` and `### [spring-26]` look like ordinary categories. They can escape the unrecognized list and leave an earlier release looking current.

Neither `source-unavailable` nor `unknown-first-release` fails the run by itself. A missing date appears as `null`. Check dates, tags and actual availability separately.

A `history` checks entries. An `archive` holds other historical material. Both skip current task, command option and inline path checks. Other rules still apply, including links, security, structure, code blocks, style and duplication.

Keep live instructions in a current guide. In a mixed guide, show an old command in a `text` block and put the active command in a shell block. Compare both behaviors against the relevant versions in a trusted environment.
