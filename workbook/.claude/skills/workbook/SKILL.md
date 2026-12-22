---
name: workbook
description: Read and change this project's workbook (task list, handover, flowchart, and the tabs of its page), which lives in swamp. Use at the start and end of a session, when a piece of work is finished, and whenever asked what is next, what is blocked, or to change a task, the flowchart or the workbook's page. Not for spreadsheets or Excel workbooks.
---

# The workbook: tasks, handover, flowchart, tabs

They are records of swamp behavior `workbook`, the only copy: no file holds them. The
"Workbook" part of this repo's CLAUDE.md or AGENTS.md has what differs per project: the
server's address, the page's address, and another name if the behavior has one. What "done"
and "proven" mean is up to the project too.

## Read

```bash
swamp data query 'modelName == "workbook" && name == "open"' --select attributes.list       # all open tasks in order, titles only
swamp data query 'modelName == "workbook" && name == "task-45"' --select attributes.body    # one task's text
swamp data query 'modelName == "workbook" && name == "handover"' --select attributes.text
```

Start with the list; read a task's text only when you work on it. "(after 18)" means it
waits for task 18.

## Change

Start every shell call that changes something with this line (a new call forgets it). With a
server address in CLAUDE.md, add `--server <address>` before `--literal-inputs`:

```bash
wb() { swamp behavior run workbook "$@" --literal-inputs; }
```

In PowerShell 7 it is `function wb { swamp behavior run workbook @args --literal-inputs }`, and
`Get-Content new.json | wb handover --stdin` takes the place of `< new.json`.

```bash
wb add --input title="…" --input body="…" --input section=next --input after:json='[18]'
wb edit --input id=45 --input oldText="…" --input newText="…"    # one piece; or title, body, group, after
wb move --input id=45 --input before=42                          # or --input section=later: to its end
wb done --input id=45                                            # `reopen` undoes it
wb handover --input oldText="…" --input newText="…"
wb handover --stdin < new.json                                   # {"text": "…"}: all of it
```

`wb removeTask --input id=45` deletes a task and its history: only for one that should never have
been there. An earlier text of a task, box, tab or the handover, oldest first:

```bash
swamp data query 'modelName == "workbook" && name == "task-45" && version >= 0' --select '{"version": version, "text": attributes.body}' --json
```

`wb backup --input folder=~/backups/<project>` writes all records to a file there, if anything changed;
`restore` takes such a file, into an empty workbook only. Ask where backups go before the first one.

### Sections of the task list

```bash
swamp data query 'modelName == "workbook" && specName == "section"' --select '{"id": attributes.id, "note": attributes.note}'
wb section --input id=small --input title="Small" --input note="any time" --input before=later
wb removeSection --input id=small    # only without tasks
```

### The flowchart, when a piece is built or changed

```bash
swamp data query 'modelName == "workbook" && specName == "box"' --select '{"id": attributes.id, "title": attributes.title, "built": attributes.built}'
swamp data query 'modelName == "workbook" && name == "box-render"' --select attributes.text
wb box --input id=render --input built:json=true --input note="Proven 2026-12-22"                 # only what is given changes
wb box --input id=new-step --input title="New step (name)" --input below=render --input text="…"  # a new one; lower rows move down
wb box --input id=render --input to:json='[{"id":"new-step","label":"result"}]'                   # all its arrows; "back":true is dashed
wb removeBox --input id=new-step
```

`tasks:json='[18]'` links a box to its tasks.

### The page's tabs

```bash
wb view --input id=notes --input title=Notes --input layout=files --input folder=docs/notes --input before=handover
wb removeView --input id=notes      # what it showed stays
```

Layouts: `list` (tasks; `sections` limits which), `flow` (the boxes), `text` (its own `text`, and
`handover` or one `file`), `files` (the md files of a `folder`). The page reads only the files
its `app.yaml` names; more needs `install` with other `files`, and the owner's approval.

`addMany` and `boxMany` take several at once: use them rather than a loop.

## Rules

- When a task is done, run `done`: never write "finished" in its text. Its number is never
  used again.
- The handover says what is true now and the next session needs. Overwrite it; no history,
  and nothing the task list already says.
- People read and change the same records on the page. Read a record again before you overwrite a whole text: it may have changed there.
- Never edit the page in `extensions/apps/` to change what it shows: it is a copy, and
  everything on it is a record or a file.
