# @aaddrick/workbook

A project's workbook, kept as swamp records: a task list in order, a handover and a flowchart, with a
page that shows them in tabs. The page can also show the repo's own md files. Agents read and change
the workbook with short commands (a skill), people on the page. The page holds no project content, so
nobody spends time or tokens on editing a website.

| Part | Where |
|---|---|
| Behavior type and its tests | `extensions/behaviors/workbook.ts` |
| Report: tasks and handover as one page of markdown | `extensions/reports/workbook.ts` |
| The page, a swamp app. Not in `extensions/apps`, or every repo would also list it without a title of its own | `page` |
| Skill for agents, with blanks that `install.ts` fills in | `skill/SKILL.md` |

A repo loads the behavior and the report live from here. It gets copies of the page and the skill.

## Set up a repo

In the root of the repo, with `<here>` as the path of this folder:

```bash
swamp extension source add <here> --only behaviors,reports
swamp behavior create @aaddrick/workbook workbook
swamp behavior run workbook setup --input folders:json='["docs/decisions"]' --input file=CLAUDE.md
deno run -A <here>/install.ts --title "Acme shop: tasks, flowchart, handover, decisions"
swamp app approve @aaddrick/<repo>-workbook     # the owner; asks first
```

- **With a running `swamp serve`**: restart it after the first command, then give the others
  `--server <address>`. The page needs serve with its dashboard on (`--dashboard`), and is at
  `/apps/@aaddrick/<repo>-workbook`.
- **`setup`** makes three sections (next, waiting, later) and the tabs: tasks, flowchart, handover,
  one for each folder and one for the file. Both inputs can be left out.
- **`--title`** is all that swamp's app menu shows besides the name: say which project it is and what
  is in it, in at most 100 characters.
- **`--files`** sets which files the page may read: `docs/**/*.md`, `CLAUDE.md`, `AGENTS.md` and
  `README.md` if left out, `none` for a page with records only.
- **In the repo's CLAUDE.md**, say that the `workbook` skill is to be read at the start of a session, and
  what "done" and "proven" mean in that project.
- **Commit** `extensions/apps/`, `.claude/skills/workbook` and `models/`. The source path is in
  `.swamp-sources.yaml`, which swamp keeps out of git, so a fresh checkout needs the first command again.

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
`skill/SKILL.md`, and every method with its inputs in `swamp behavior list workbook --json`.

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

| Changed | Then |
|---|---|
| The behavior | run its tests; a running serve uses it at once. New fields need a new `version` with an `upgrades` entry |
| The report | restart serve |
| The page | build it (below), commit `dist/`, run `install.ts` in each repo |
| The skill, or `install.ts` | run `install.ts` in each repo |
| A permission in the page's `app.yaml`, also `--files` | the owner approves the page again; until then it is off |

`install.ts` run again without arguments keeps what the repo chose before.

```bash
deno test --allow-net=none extensions/behaviors/

cd page && bun install
swamp app build && bunx tsc --noEmit && bun test    # in this order: the build writes the types
```
