# @aaddrick/workbook

A project's workbook, kept as swamp records: a task list in order, a handover, a flowchart, and a
page with tabs that shows them next to the repo's own md files. Agents read and change it with
short commands (a skill), people on the page. The page holds no project content, so nobody spends
time or tokens on editing a website.

| Part | Where |
|---|---|
| Behavior type and its tests | `extensions/behaviors/workbook.ts` |
| Report: tasks and handover as one page of markdown | `extensions/reports/workbook.ts` |
| The page, a swamp app. Not in `extensions/apps`, or every repo would also list it without a title of its own | `page` |
| Skill for agents, with blanks that `install.ts` fills in | `skill/SKILL.md` |

## In a repo

```bash
swamp extension source add <this folder> --only behaviors,reports
swamp behavior create @aaddrick/workbook workbook
swamp behavior run workbook setup --input folders:json='["docs/decisions"]' --input file=CLAUDE.md
deno run -A <this folder>/install.ts --title "Acme shop: tasks, flowchart, handover, decisions"
swamp app approve @aaddrick/<repo>-workbook     # the owner; asks first
```

If the repo has a running `swamp serve`, give all but the first `--server <address>`, and run
`swamp serve reload` after the first. The page needs
serve with its dashboard on (`--dashboard`). The title is all that swamp's app menu shows besides the name, so say
which project it is and what is in it (100 characters at most). `--files` sets which files the page
may read; by default `docs/**/*.md`, `CLAUDE.md`, `AGENTS.md` and `README.md`. With `--files none` it reads none,
and shows only records.

`install.ts` run again updates the page and the skill and keeps what was chosen before.

## Changing the page

```bash
cd page && bun install
swamp app build && bunx tsc --noEmit && bun test    # in this order: the build writes the types
```

Then commit `dist/`, and run `install.ts` in each repo. Tests of the type:
`deno test --allow-net=none extensions/behaviors/`.
