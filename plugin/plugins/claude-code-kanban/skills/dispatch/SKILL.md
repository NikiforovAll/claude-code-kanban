---
name: dispatch
description: Dispatch tasks to new Claude Code sessions in the kanban board's terminal, or continue one that stopped. Use when the user asks to dispatch or delegate a task to another session, or to resume a stopped session with a follow-up.
argument-hint: '<task> [--handoff] [--child | --group <name>] [--model haiku|sonnet|opus|fable] [--worktree [name]] [-- <claude args>]'
---

# Kanban dispatch

The guide ships with the `claude-code-kanban` binary, so it always matches the commands that binary accepts. Load it before running any dispatch command:

```bash
claude-code-kanban skills get dispatch
```

Fall back to `npx claude-code-kanban` when the bare binary is not on PATH. If `skills get` is unknown, the installed cck is too old: tell the user to update it, and do not guess commands.

## Reply

End every spec with the reply line, because you usually need the result to continue:

```text
When you are done, or cannot finish, send the result to <your peer name> with the SendMessage tool, then stop.
```

A resumed session gets a new peer name, and the reply line still names the old one. After this session resumes, send each worker in `dispatch list` your new name with `SendMessage`. A worker that `dispatch resume` continues keeps the name from its `--name`.

A follow-up to a stopped worker (`dispatch resume --spec`) ends with the same reply line.

`--handoff` is a skill argument that drops the reply line: the session owns the task, and the user follows it on the board. Keep it out of the `dispatch start` command.

## Name a worker

When you tell the user about a worker (you started it, it reported, it waits), write its name as a markdown link, `[fix-login](<link>)`. A click in the terminal opens its session. The link is `link` in the JSON of `dispatch start` and `resume`; later, `session map --find <name>` prints it.

## Track on the board (optional)

When the user asks to track the dispatched work, give each worker a card:

1. Create one card per worker with `TaskCreate`.
2. Right after each `dispatch start`, set the card's `owner` to the worker's `--name` and its status to `in_progress`. The card then links to the worker's session.
3. Set the card to `completed` when the worker reports.

## Orchestration patterns

Use request-reply, handoff or orchestrator-workers directly. When another shape fits better (a separate reviewer, steps that feed each other, a sub-orchestrator, a decision for the user), propose it in one line, the pattern and why, and dispatch only after the user agrees, unless the user named it. Details: [references/orchestration-patterns.md](references/orchestration-patterns.md).
