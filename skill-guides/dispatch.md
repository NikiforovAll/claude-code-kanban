# Dispatch guide

A dispatch is a plain Claude Code session that cck starts in its embedded terminal, with your spec as the first message. It is an ordinary session: it shows in the sidebar, its card links back to you, and the user can open its terminal at any time. cck only starts it.

## Spec

The started session sees only the spec, not this conversation, so the spec carries everything it needs.

cck sends nothing back. To hear from the session, the spec tells it to `SendMessage` you and names you. Your name is auto-assigned (e.g. `claude-code-hub-06`); `ListAgents` prints it as "This session is <name>".

## Start

```bash
claude-code-kanban dispatch start --cwd <dir> --spec-file <spec.md> --name <name> (--child | --group <group>) --json -- <claude args>
```

- `--name` is the sidebar name and the session's peer name. Kebab-case and unique: `fix-login-redirect`.
- Every dispatch picks its **place** in the sidebar. Ask one question: will its result come back to you?
  - Yes: `--child`. It is your part of the work (a fix, a review, research you will use). Its card shows under yours, wherever yours is.
  - No: `--group <group>`. It is separate work the user follows on the board (a handoff, an unrelated task). `<group>` names the effort (`auth-refactor`, or a path like `auth-refactor/api`); pass the same group to each dispatch in that effort. A group it makes goes when none of its sessions shows as active; an existing group stays.
  - If you cannot tell, ask the user in one line before you start the session.
- `--spec-file` keeps a long spec out of shell quoting.
- Everything after `--` goes to `claude` as it is: any flag in `claude --help`, e.g. `-- --permission-mode auto --add-dir ../shared`. Keep each value one shell word of plain characters (no quotes, `%` or control characters); long text belongs in the spec. cck owns the session id, name, model and worktree, so pass those with its own flags.
- After a cck restart the terminal comes back with `claude --resume <id>` alone, so the args after `--` apply to the first run only.
- The result holds the `session` id and its `link`.

`claude-code-kanban help dispatch start` lists cck's flags (`--model`, `--worktree` and more); `claude --help` lists the ones you can pass after `--`.

## Messages and status

A message from the session arrives here as a new turn. Reply with `SendMessage` to its name.

A session that ended is not gone: see [Continue a stopped session](#continue-a-stopped-session).

A crashed session sends nothing. To learn when one ends, `SendMessage` it with `notify_when_idle: true`, or look:

```bash
claude-code-kanban dispatch list --json            # still running in cck's terminal
claude-code-kanban session view <session-id>       # its transcript path; read the last lines
```

## Route a message

Before you send work to a session the user names by ticket, branch, folder or name, find it. Do not guess from `ListAgents`, which has no group, folder or branch.

```bash
claude-code-kanban session map --find <ticket, branch or name>   # the one session and what to do with it
claude-code-kanban session map --group <group>                   # everything in one group
```

- `live`: `SendMessage` to the name in the action line.
- `stopped`: `dispatch resume`, see the next section.
- No match: try `session search <text>`, then ask the user or start a new dispatch.
- Several matches: give more of the name or branch, or show the user the link of each and ask.
- "Only the Active view was searched": the match is partial, and an older session can fit better. Add `--all` when the match is not the one you expect.
- The branch is the current branch of the session's folder. For a ticket, also try the number alone (`--find 3438`), which matches session names, and ask the user when the name and the branch point at different sessions.
- The lookup takes a session the Active view shows before an old one. Add `--all` to see the old sessions of a branch too.

## Send a copy of a session

When a task needs what this conversation knows, such as one fix out of a triage, start a copy of this session instead of writing it all into a spec:

```bash
claude-code-kanban dispatch resume --fork --name <name> --spec-file <task.md> --json -- <claude args>
```

- The copy holds the whole conversation up to now, under its own id and card, nested under yours. You are its starter, so it is in your `dispatch list`. You go on as you were.
- cck tells the copy, above your spec, that it is a copy, what your peer name is, and that you go on with the other work. It still sees your open tasks and unanswered questions, so give it one task and say where that task ends. Close with the reply line.
- It runs in the same folder as you, on the same files, so leave the files of its task alone until it reports. When you both must edit them, start a new dispatch with `--worktree`.
- Each turn of the copy carries the whole conversation. When a short spec says enough, `dispatch start` costs less.
- A session id after `--fork` copies that session instead. `--task-list` works as in `dispatch start`.

## Continue a stopped session

When a session you need is not running (it ended, crashed, or the user closed its terminal), continue it. Do not start a new one: a new session has none of its context.

```bash
claude-code-kanban dispatch list --stopped --cwd <dir>                                 # find it
claude-code-kanban dispatch resume (<session id> | --name <name>) --spec-file <follow-up.md> --json -- <claude args>
```

- The session comes back under the same id, name and card, with its whole conversation. You become its starter, so it is in your `dispatch list`.
- The follow-up is its next message. It already has the first spec, so write only what is new, and end with the reply line.
- Without `--spec` it comes back idle, for the user to drive or for a later `SendMessage`.
- `dispatch list --stopped` shows your own stopped sessions of the last 7 days, 10 at most, newest first. Narrow it with `--cwd`, `--group` or `--name`; `--all` adds other starters' sessions. A full session id resumes any session on the board, dispatched or not.
- The model stays. The permission mode and the other args after `--` of the first run do not apply again, so pass the ones you still need, e.g. `-- --permission-mode auto`.
- Refused, with the reason: the session still runs (use `SendMessage`), it runs outside cck, or its folder is gone. For a folder that is gone, start a new dispatch and give it the transcript path from `session view`.
