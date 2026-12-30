# Write command examples a reader can check

Give the reader a command, its starting directory, the version you tried and the result to look for. Explain which inputs to replace. For a destructive operation, show a safe way to inspect its scope first. Keep an example of a retired option in a migration guide or a [history](./releases.md).

## Start with one command

Better README reads a local inventory of options. It never asks a program for help. Start with a frequently copied example and compare the inventory with the actual argument definitions.

Try this in a trusted checkout of Better README.

```sh
node bin/betterreadme.mjs --format json .
```

Look at `interfaces` for the version and source of each inventory. Find this guide in `interfaceChecks`. The row should say `checked` with one option. The definition lives in [the checker](../interfaces/betterreadme.json). The command line reads the same definition from its own installation.

A successful check covers the option names and the presence of values. Verify the effect, valid values, required combinations, permissions and exit status in the project's own tests.

## Connect a local inventory

Suppose a tool can send a file. Its argument parser uses this JSON definition in `send.json`.

```json
{
  "options": {
    "file": { "type": "string", "short": "f" },
    "quiet": { "type": "boolean" }
  }
}
```

Add an entry to [the configuration](../README.md#configuration).

```json
{
  "interfaces": [
    {
      "command": "ferry send",
      "aliases": ["row send"],
      "path": "send.json",
      "format": "parseArgs",
      "version": "2.4.0",
      "complete": true,
      "features": ["local"],
      "removed": ["--silent"]
    }
  ]
}
```

Use the entire command name, including any subcommand. Give each alias its full spelling. The longest matching prefix wins. Register each command separately. A parent inventory does not supply the options of its children.

Commands and aliases use up to 200 characters and a single space between words. After an optional `./`, each word starts with an ASCII letter, digit or underscore. The rest can also include dots, plus signs, hyphens and slashes between path components. Option words and package names starting with `@` cannot be part of the command prefix.

```sh
ferry send -f report.txt --quiet
```

With this configuration, the row lists two options. Removing the filename and the quiet flag leaves a missing value. Replacing the quiet flag with the retired spelling gives a removal error. Use a short example in the README and put the option table in the reference.

## Choose the evidence

- `parseArgs` accepts strict option definitions with `boolean` and `string` types. A single short name, a typed default and `multiple` are optional. The top level accepts `options`, optional `allowPositionals` and optional `strict` set to true. A bare word leaves the command scope uncertain unless both `allowPositionals` and `complete` are true. Keep a parent inventory partial if it can dispatch to children.
- `help` reads a structured help snapshot. It needs the exact command, whether it can run, direct child names and options. Each option lists its spellings, a type and a nonempty deprecation message or `null`. The checker also accepts the `number` type for a value.

Use one dash and a single ASCII letter or digit for a short option. A long option starts with two dashes and an ASCII letter or digit. The name can contain up to 96 ASCII letters, digits, underscores or hyphens. Other spellings, including `-?` and `--set.value`, invalidate the inventory.

Here is a partial help snapshot for the same command.

```json
{
  "command": "ferry send",
  "runnable": true,
  "complete": false,
  "commands": [],
  "options": [
    { "flags": ["-f", "--file"], "type": "string", "deprecated": null },
    { "flags": ["--quiet"], "type": "boolean", "deprecated": "Use the log setting" }
  ]
}
```

Change the format to `help`, set the path to this snapshot and change `complete` from true to false in the binding. The checker can warn about a deprecated flag even with partial data. A group of commands can set `runnable` to false and list children as objects with a `name`.

A help snapshot can also carry `description`, `usage`, `examples`, `arguments`, `version`, `features` and `complete`. The optional `status` of a command, child or option can be `stable` or `beta`. A child can also carry `description` and `hasCommands`.

An option can also carry `name`, `description`, `placeholder`, `multiple`, `required`, `default` and `values`. The checker accepts these metadata fields without validating their contents or enforcing them. Unknown fields at those levels or an unsupported status make the inventory unusable. Record removed spellings in the binding and omit them from the active options.

### Bind the right release

Record the source path, exact version and enabled features. Features are descriptive. A maintainer must verify that the build uses them. If a local package tracks this command, add `"versionSource": "package.json"`. A missing or mismatched version prevents a conclusion. Otherwise the version is the maintainer's statement.

An entry with no group covers ungrouped documents. Add `group` with the name of a [document group](./organization.md) for its own binding. A different group version prevents a check. Use separate groups for different versions or feature sets.

In nested instruction files, a relative command such as `node bin/cli.mjs` or `node cli.mjs` needs a group with an explicit working directory. The heuristic looks for a slash in the command prefix or a dot in a later word. Check extensionless script names manually. A command found by name can still use its binding.

Set `complete` to true only for an exhaustive inventory with exact spellings, including inherited options and aliases. Leave it false for extensible commands or partial extracts. List a removal only when the release explicitly removed that spelling.

### Keep the data current

Have a trusted build compare the inventory with the program's argument definitions or generated help. Review changes to both, including the build options. Repeat for each supported release. A stale snapshot with a matching version can still mislead readers. Never run untrusted code to regenerate an inventory during review.

The checker accepts up to 64 bindings. Supply regular local JSON files with no symbolic links. The read limits for inventories and their version sources are 1 MiB per file and 8 MiB together.

## Interpret the report

The default report names unusable inventories. In CI, check that each required `interfaces[].status` is `available`. This notice alone leaves the exit status unchanged. Run with `--explain` to see all inventories and recognized commands. JSON lists each recognized invocation before inline directives. A row gives the location, command, source path, version, status and reason. Option values stay out of these rows.

| Status | Example | Next step |
| --- | --- | --- |
| `checked` | Listed spellings and values present where needed | Confirm the result in a native test. |
| `deprecated` | The inventory marks an option as deprecated. | Review the replacement and its behavior. |
| `invalid` | A removed or absent option, another command's flag, an unknown subcommand or a missing value | Fix the command or its inventory. |
| `skipped` | A placeholder, an ambiguous command, a different version or missing evidence | Review the example or supply better evidence. |

The scanner reads supported shell blocks, transcripts with dollar prompts and explicit inline instructions. It handles simple chains, continuations, short names, long names and attached long values. A double dash in option position ends option parsing. With `parseArgs`, attach a negative value to a long name using an equals sign. It skips common counterexamples, dynamic arguments, archives and ambiguous forms such as bundled short options.

Coverage starts at a recognized command prefix. A typo in the executable, a document group without its own binding, unsupported shell syntax or a missing child inventory can leave commands unchecked. The first conclusive error can hide later errors in the same example. Check again after a correction. The scanner recognizes some negative introductions in English and French. Unusual wording can still lead to an incorrect result. For intentional failures, use a text block and explain the expected diagnostic.

A wrapper might forward options to a different program after an operand. For example, in `ferry exec list --all` the inner command may own `--all`. A help snapshot cannot prove the scope of a forwarded option. Review wrappers manually even when the name also exists in the outer inventory. A strict argument definition continues to parse options after accepted positional arguments.

### Read the reasons

The checker keeps the first known deprecation if a later option is uncertain. A definite error takes priority. An argument that makes the entire invocation dynamic can prevent any check.

| Reason in `interfaceChecks` | Interpretation |
| --- | --- |
| `inventory` | The recognized options match and have values where required. |
| `deprecated`, `removed` | The inventory or binding names the affected spelling. |
| `absent`, `other-command` | A complete inventory lacks the option. In the second case another command lists it. |
| `unknown-subcommand` | A complete list under a parent that cannot run lacks this child. Use `invocation` to locate the command on its line, counting from one. The argument stays private. |
| `missing-value` | The last option in a command block needs a value. An inline span may only name the option and gets `inline-mention`. |
| `possible-forwarding` | After a bare operand, an unknown option or a missing value may belong to another program. A help snapshot cannot establish where forwarding starts. |
| `ambiguous-value` | A dash can start another option. A strict argument definition rejects a separate dash-prefixed value. A help snapshot usually leaves the case open. Check the row status for `invalid` or `skipped`. |
| `unreadable`, `invalid-inventory` | Check file access, size, JSON syntax and supported fields. Compare command, version, features and completeness with the binding. A removed spelling must be absent from active options. |
| `version-unavailable`, `version-mismatch`, `group-version-mismatch` | Check the version source, binding and document group. |
| `historical`, `changed-directory`, `nested-instructions` | The current binding cannot establish the context of this example. |
| `unprompted-transcript`, `inline-mention`, `counterexample` | The text may show output, a reference or an example to avoid. |
| `dynamic-or-placeholder` | An expansion, a placeholder, a redirection or a special character such as `?`, even in quotes, prevents the check. |
| `no-child-inventory`, `ambiguous-subcommand` | A child lacks an inventory or its command scope is unclear. |
| `partial-inventory` | A missing spelling is inconclusive. |
| `unsupported-option`, `unsupported-value` | Inspect the syntax manually, including bundled short options and empty or attached values. |

## What the pilot found

Two existing projects supplied 19 matching occurrences in README and instruction files. We transcribed partial inventories from local definitions. Fifteen matched, including repeated examples. Ten of those used options. Two placeholders and two inline spans were skipped. One skipped span gave a real troubleshooting step in a table. No alert arose in these files.

We also transcribed an option from two releases. The older definition accepted it and the newer one marked it as deprecated. The checker reported that difference.

A controlled comparison used the same page and equivalent option lists in two checkers. Both found a misplaced option and a deprecation. Better README also reported a missing value and a misplaced option in an inline instruction. It skipped a dynamic argument. This small exercise tests recognition and scope. It cannot estimate accuracy across projects.
