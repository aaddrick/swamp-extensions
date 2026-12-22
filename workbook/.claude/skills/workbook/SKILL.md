---
name: workbook
description: Read and change this project's workbook (task list, handover, flowchart, and the tabs of its page), which lives in swamp. Use at the start and end of a session, when a piece of work is finished, and whenever asked what is next, what is blocked, or to change a task, the flowchart or the workbook's page.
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

Set these first; every command below uses them. With a server address in CLAUDE.md, `W` also
gets `--server <address>`:

```bash
R="swamp behavior run workbook"; W="--literal-inputs"
```

```bash
$R add --input title="…" --input body="…" --input section=next --input after:json='[18]' $W
$R edit --input id=45 --input oldText="…" --input newText="…" $W    # one piece; or title, body, group, after
$R move --input id=45 --input before=42 $W                          # or --input section=later: to its end
$R done --input id=45 $W                                            # `reopen` undoes it
$R handover --input oldText="…" --input newText="…" $W
$R handover --stdin $W < new.json                                   # {"text": "…"}: all of it
```

### Sections of the task list

```bash
swamp data query 'modelName == "workbook" && specName == "section"' --select '{"id": attributes.id, "note": attributes.note}'
$R section --input id=small --input title="Small" --input note="any time" --input before=later $W
$R removeSection --input id=small $W    # only without tasks
```

### The flowchart, when a piece is built or changed

```bash
swamp data query 'modelName == "workbook" && specName == "box"' --select '{"id": attributes.id, "title": attributes.title, "built": attributes.built}'
swamp data query 'modelName == "workbook" && name == "box-render"' --select attributes.text
$R box --input id=render --input built:json=true --input note="Proven 2026-12-22" $W                 # only what is given changes
$R box --input id=new-step --input title="New step (name)" --input below=render --input text="…" $W  # a new one; lower rows move down
$R box --input id=render --input to:json='[{"id":"new-step","label":"result"}]' $W                   # all its arrows; "back":true is dashed
$R removeBox --input id=new-step $W
```

`tasks:json='[18]'` links a box to its tasks.

### The page's tabs

```bash
$R view --input id=notes --input title=Notes --input layout=files --input folder=docs/notes --input before=handover $W
$R removeView --input id=notes $W      # what it showed stays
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
