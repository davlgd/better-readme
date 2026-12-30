# Give each question a place

The README is where a visitor decides to try the project. Make the first result possible there. Put detailed work one link away, with a link back to its starting point. For a small project, headings in one file can do the same job.

## Choose a document

Imagine a reader who wants to count files in a folder. The same command could appear on several pages for different reasons.

| Question | Where to answer | Example |
| --- | --- | --- |
| Will this work for me? | [README](./readme.md) | Show one count and say whether hidden files count. |
| Can I learn it on a safe example? | [Tutorial](../templates/tutorial.md) | Create a sample with two files, count them and check the result. |
| How do I exclude a folder in my existing job? | [Procedure](../templates/procedure.md) | State the starting folder and version, show the edit, verify the count and explain how to undo it. |
| What does each filter accept? | [Reference](../templates/reference.md) | Define input, defaults, precedence, exclusions and exit status. |
| Why does a shortcut to a folder change the result? | [Explanation](../templates/explanation.md) | Trace two paths to one file and explain how duplicates are handled. |
| Why did we choose that behavior? | [Decision record](../templates/decision.md) | Record alternatives, trade-offs, date, owner and what could reopen the decision. |
| What changed for a saved job? | [History or migration](./releases.md) | State which releases changed the default and how to keep the old count. |
| How can I change the implementation? | [Contribution guidelines](./contributions.md) | Point to setup, the tests for this behavior and the review policy. |

A procedure may be printed or used offline. Repeat a prerequisite that prevents a mistake, state which version it applies to and link to the authoritative reference. Keep the complete table of defaults in one place. When it changes, find earlier examples that rely on the old default.

## Limit an instruction to its reader

The contribution guide owns shared checks. A root instruction file can link there and add permission boundaries, generated files to leave alone and what evidence to return. A nested file should name the component it affects. Record which instructions a tool actually loads and in which order. If two files conflict and precedence is unknown, stop and ask the maintainer before acting.

A skill is a procedure. Use the [skill outline](../templates/skill-outline.md) to name its trigger, inputs, trusted sources, limits, result and recovery path. Put optional details in references beside it. Include a short example of a task the skill must decline or escalate. Check the rules of the actual host independently.

A parent guide can require root checks. A nested one can add client tests in the client directory. Both instructions can apply. If one says to hold a lock while writing and the other says to release it first, identify the operation and the lock. Read the implementation or test the invariant under controlled conditions. Similar wording alone cannot establish a contradiction.

## Follow versions and translations

For each translation, identify the source page, revision, owner and how to report drift. Keep commands and identifiers in their actual spelling. Link to the corresponding version of the reference. If that translation is missing, label the fallback language or version before sending a reader there.

Keep past instructions in a [history or archive](./releases.md#check-a-history). For supported versions, label the version, component and platform on the page. A current instruction for a maintained earlier line still needs evidence for that line.

## Select a set of documents

In `.betterreadme.json`, name each group and the files or folders it covers. Paths, exclusions and working directories start at the repository root. This example checks a skill with its references, plus a translated client guide. Replace these paths with the ones your project has.

```json
{
  "groups": [
    { "name": "skills", "paths": ["skills"], "scope": "." },
    { "name": "server", "paths": ["server/skills", "server/AGENTS.md"], "scope": "server" },
    {
      "name": "client-fr",
      "paths": ["client/AGENTS.md", "manual/fr"],
      "exclude": ["manual/fr/old"],
      "scope": "client",
      "language": "fr",
      "platform": "desktop",
      "version": "4.2"
    }
  ]
}
```

Only `name` and `paths` are required. Use short labels with letters, digits, dots, underscores, plus signs or hyphens, beginning with a letter or digit. Give a document at most one group. Within the group, duplicate selections count once. An exclusion removes a path from that group. A default file, an `include` or a [typed document](./contributions.md#check-a-draft-offline) can still select it.

Use `scope` for the directory whose manifests govern the commands. A missing scope directory is an error. A missing task manifest leaves a task unchecked. A component can deliberately link its manifest to a file elsewhere in the repository. The checker never searches for a parent manifest. Guides default to the repository root. Nested component instructions need an explicit scope for task checks.

When an example changes directories, a task can lose its evidence. Entering a fresh clone from a component does not restore the component context. Check these steps manually.

Inline paths in a scoped file use that directory. Local links stay relative to the document. Skills selected by a group need a scope when nested. A plain `include` of a skill keeps the root default for compatibility.

Language and platform label the audience. They do not prove that a translation is complete or that a command works on a platform. An explicit `version` limits task and inline path checks to a matching `package.json` version in that scope. Versions must match exactly. For example, `4.2` differs from `4.2.0`. A different or unavailable version leaves those checks open. Read the status in `--explain` or `selection.groups` and the reasons in `taskChecks`. Review other version schemes separately.

An unlabelled guide can still duplicate a paragraph from a labelled one. Within a scope, two explicit and different language, platform or version labels separate the files for this check.

For nested instructions, `unscoped` counts files that need an explicit working directory. When every file lacks a scope, version evidence is unavailable. Otherwise `versionSource` identifies the manifest for the scoped files. A version match applies to those files alone.

For security checks, the checker matches selected Markdown instruction names regardless of case. An older `include` keeps the guide role and root task checks for lowercase names like `docs/agents.md`. A named group treats that file as an instruction file. A component's rule folders and instruction names are also recognized relative to its explicit scope. A same-folder instruction alias can share a target's group only within its selected paths and outside its exclusions.

## Check the coverage

Run this from a Better README checkout. For another project replace the dot with its folder.

```bash
node bin/betterreadme.mjs --explain .
```

Read the selected paths, group names and exclusions. In a JSON report, `documents` lists what the rules saw. The `selection` object describes exclusions and limitations. `counts` there counts exclusion events, including skipped folders. Only the first 250 examples appear. A link target read for an anchor check does not become a selected document.

A group walks up to eight folders below each starting directory. It reads Markdown files and supported [instruction files](../RULES.md#agent-instruction-files), including rule files ending in `.mdc` in their rule folders. It skips symbolic links and skips generated and dependency folders below the starting path. You can explicitly select a starting file or folder inside such a directory.

An ignored file can still be absent from the local inventory. Use `include` to read a known, ignored file. Without repository metadata, default discovery stops after four levels and recognizes simple ignore entries. A group can start deeper in the tree.

Look at `selection.skippedPaths` for named paths that the walk excluded, and `selection.unmatchedExclusions` for exclusions it never used. The latter can indicate a typo or a folder already covered by another exclusion. The text report also calls out empty groups, skipped requests, unused exclusions and unconfirmed versions. Check the listed coverage before relying on a clean result.

Group walks share a limit of 100,000 directory entries. A scan reads regular text files of at most 4 MiB each. Larger files cannot supply evidence. The checker stops if the documentation exceeds 32 MiB or 4,096 files, including linked pages. Limit broad selections to the intended folders.
