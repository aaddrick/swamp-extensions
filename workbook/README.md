# @aaddrick/workbook

A project's workbook, kept as swamp records: a task list in order, a handover and a flowchart, with a
page that shows them in tabs. The page can also show the repo's own md files. Agents read and change
the workbook with short commands (a skill), people on the page. The page holds no project content, so
nobody spends time or tokens on editing a website.

**The records are only on the machine that runs swamp for the repo**, in `.swamp/`, not in git. A clone,
another worktree or a CI job doesn't have them, and `git clean -fdx` deletes them. To share a workbook, use
one `swamp serve`; to be safe, [back it up](#back-up-and-restore).

## Set up a repo

In the root of the repo:

```bash
swamp extension pull @aaddrick/workbook    # brings the skill too
swamp behavior create @aaddrick/workbook workbook
swamp behavior run workbook setup --input folders:json='["docs/decisions"]'
swamp behavior run workbook install --input title="Acme shop: tasks, flowchart, handover, decisions" --input files:json='["docs/**/*.md"]'
swamp app approve @local/<repo>-workbook     # a person, not an agent; asks first
```

To work on the workbook itself, load it from a checkout in place of the first line:
`swamp extension source add <this folder> --only behaviors,reports`.

- **The skill** lands in the repo's skills folder (`.claude/skills/workbook`) with the first command.
- **`setup`** makes three sections (next, waiting, later) and the tabs: tasks, flowchart, handover, one
  for each of `folders`, and one for `file` (such as `README.md`). Both can be left out.
- **`install`** writes the page to `extensions/apps/<repo>-workbook`, and a "Workbook" part in CLAUDE.md, or
  in AGENTS.md if there is only that one. The rest of the file is left alone. That part tells coding agents
  to read the tasks and the handover at the start of a session, and **to keep the workbook up to date without
  being asked**. If you don't want that, say so outside the part.
  - `title` is all that swamp's app menu shows besides the name: say which project it is and what is in
    it, in at most 100 characters.
  - `files` are the files the page may read. Without it, none: then leave out `folders` and `file` too.
  - `server` is the address of the repo's `swamp serve`, if it has one. It is written into CLAUDE.md, so in a
    repo you share give one that works for the others too.
  - `name` and `collective` make the page's name, `@<collective>/<name>-workbook`. They are the repo's folder and
    `local` if left out. Choose before the first approval: a new name is a new page to approve.
- A repo has room for one workbook.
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

Every change keeps the version before it, 50 back; removing a record removes them too. A change can name
the version it was made from (`seen`) and is refused if the record changed since. The page does that
whenever someone edits a text or a title. The commands are in the skill, also for reading an earlier version, and every method with its inputs in `swamp behavior list workbook --json`.

## Back up and restore

```bash
swamp behavior run workbook backup --input folder=~/backups/acme-shop
```

It writes every record to one JSON file in that folder, on the machine that runs swamp for the repo, and only
if something changed since the last one. It keeps the newest 30 (`--input keep:json=60` for more) and deletes
only files it wrote itself, which are called `<repo>-<behavior>-<time>.json`. Two repos with the same folder name
need a backup folder each. An empty workbook is refused, so that lost data never pushes good backups out.

- A folder on the same disk helps against `git clean` and mistakes, not against a dead disk. For encrypted copies
  elsewhere, point a backup tool at that folder; `@magistr/restic` in the swamp registry does it from a workflow
  (not tried here).
- A task taken out with `removeTask` is still in older backups: delete those too if it held a secret.

To do it every day, give the repo's `swamp serve` a workflow (`swamp workflow create workbook-backup`):

```yaml
trigger:
  schedule: "30 3 * * *"
jobs:
  - name: backup
    steps:
      - name: backup
        task:
          type: behavior
          behavior: workbook
          methodName: backup
          inputs:
            folder: ~/backups/acme-shop
```

`restore` puts them back, only into an empty workbook (one just created, without `setup`):

```bash
swamp behavior run workbook restore --stdin --literal-inputs < ~/backups/acme-shop/acme-shop-workbook-<time>.json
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

## Windows

Made on Linux and not tried on Windows. The behavior and the page have nothing that ties them to one system.
The commands are written for bash and zsh; the skill has the PowerShell 7 form of its shortcut.
