# @aaddrick/workbook

A project's workbook, kept as swamp records: a task list in order, a handover and a flowchart, with a
page that shows them in tabs. The page can also show the repo's own md files. Agents read and change
the workbook with short commands (a skill), people on the page. The page holds no project content, so
nobody spends time or tokens on editing a website.

## Set up a repo

In the root of the repo:

```bash
swamp extension pull @aaddrick/workbook    # brings the skill too
swamp behavior create @aaddrick/workbook workbook
swamp behavior run workbook setup --input folders:json='["docs/decisions"]'
swamp behavior run workbook install --input title="Acme shop: tasks, flowchart, handover, decisions" \
  --input files:json='["docs/**/*.md"]'
swamp app approve @aaddrick/<repo>-workbook     # a person, not an agent; asks first
```

To work on the workbook itself, load it from a checkout in place of the first line:
`swamp extension source add <this folder> --only behaviors,reports`.

- **The skill** lands in the repo's skills folder (`.claude/skills/workbook`) with the first command.
- **`setup`** makes three sections (next, waiting, later) and the tabs: tasks, flowchart, handover, one
  for each of `folders`, and one for `file` (such as `README.md`). Both can be left out.
- **`install`** writes the page to `extensions/apps/<repo>-workbook`, and a "Workbook" part in CLAUDE.md
  that tells sessions to read the tasks and the handover first. It goes in AGENTS.md if there is only
  that one. The rest of the file is left alone.
  - `title` is all that swamp's app menu shows besides the name: say which project it is and what is in
    it, in at most 100 characters.
  - `files` are the files the page may read. Without it, none: then leave out `folders` and `file` too.
  - `server` is the address of the repo's `swamp serve`, if it has one.
- **With a running `swamp serve`**: restart it after the first command, and give the others
  `--server <address>`. The page needs serve with its dashboard on (`--dashboard`).
- **Add to CLAUDE.md yourself**, outside the Workbook part, what "done" and "proven" mean in the project.
- **Commit** `extensions/apps/`, the skill, `models/`, CLAUDE.md and swamp's lockfile. A fresh checkout
  gets the package back with `swamp extension install`. The path of a local source is in
  `.swamp-sources.yaml`, which swamp keeps out of git, so it has to be added again.

## What is stored

| Record | Holds |
|---|---|
| `task-<n>` | title, text, section, group, place in the order, the tasks it comes after, when it was finished |
| `section-<id>` | a heading of the task list and what belongs under it |
| `box-<id>` | a box of the flowchart: title, text, built or not, column and row, its arrows, its tasks |
| `view-<id>` | a tab of the page: title, layout (`list`, `flow`, `text`, `files`) and what it shows |
| `handover` | one text |
| `open` | the open tasks in order with what blocks them, written again by every change to a task or section |

Every change keeps the version before it, 50 back. A change can name the version it was made from
(`seen`) and is refused if the record changed since; the page always does. The commands are in
the skill, and every method with its inputs in `swamp behavior list workbook --json`.

## Back up and restore

The records are in the repo's `.swamp/`, not in git. This writes them all to one file:

```bash
swamp data query 'modelName == "workbook" && specName in ["section","task","box","view","handover"]' --json |
  jq '[.results[]] as $r | def of(s): [$r[] | select(.specName == s).content];
      {sections: of("section"), tasks: of("task"), boxes: of("box"), views: of("view"), handover: of("handover")[0]}' > workbook.json
```

`restore` puts them back, only into an empty workbook (one just created, without `setup`):

```bash
swamp behavior run workbook restore --stdin --literal-inputs < workbook.json
```

## Change it

| Part | Where | After a change |
|---|---|---|
| Behavior type | `extensions/behaviors/workbook.ts` | run its tests; a running serve uses it at once. New fields need a new `version` with an `upgrades` entry |
| Report: tasks and handover as markdown | `extensions/reports/workbook.ts` | restart serve |
| The page, a swamp app | `page` | build it (below), commit `dist/`, run `install` in each repo |
| The skill | `.claude/skills/workbook` | in each repo `swamp extension source rm <this folder>` and `add` it again: swamp never overwrites a skill that is there |

- In a repo that pulled the package, `swamp extension update @aaddrick/workbook` comes first.
- `install` without inputs writes everything again and keeps what the repo chose. When `files` changes,
  a person approves the page again; until then it is off.
- The page's source isn't in `extensions/apps`, or every repo would also list it without a title of its own.
- The page contains other people's code: after adding a dependency, run `page/licenses.mjs` again.
- `manifest.yaml` names every file of the built page, so the build gives them fixed names.

```bash
deno test -A extensions/behaviors/      # without -A it skips the test of `install`

cd page && bun install
swamp app build && bunx tsc --noEmit && bun test    # in this order: the build writes the types
```
