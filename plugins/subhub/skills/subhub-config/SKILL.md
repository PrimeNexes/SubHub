---
name: subhub-config
description: Set up or change SubHub - which agents can start its sub-agent, the accounts it runs on, and what each sub is for (model, notes, order, on or off). Use only when the user asks to set up, connect, change or fix SubHub.
disable-model-invocation: true
---

# SubHub settings and setup

Do only what the user asked. Start with `subhub status`: the accounts ("subs") and whether they work, the agents that can start SubHub's sub-agent, and anything that needs fixing. If `subhub` isn't found, use `~/.subhub/bin/subhub`. On a Mac the SubHub app does all of this too.

## Agents: where SubHub's sub-agent shows up
Connecting an agent writes one sub-agent called `subhub` in that agent's own format and folder (Claude Code, Codex, Cursor and Antigravity also get the skills). The agent sees it next to its built-in sub-agents, with a list of the subs and what each is for, and starts it on its own when a task suits a sub, or when the user asks. SubHub keeps that list up to date. SubHub adds no hooks and writes nothing in CLAUDE.md or AGENTS.md.

- `subhub connect <agent…>` and `subhub disconnect <agent…>`; `all` is every agent on this computer. The names: `claude codex cursor gemini` (Antigravity) `opencode copilot gemini-cli grok droid qwen kiro kimi goose kilo devin auggie junie cline shared` (Amp, Crush, Pi, Warp and Zed, through the shared skills folder).
- `subhub connect <agent> --show` prints exactly what would be written, and writes nothing. Offer it when the user wants to know first.
- Connecting also lets the agent run `subhub list`, `ask` and `job` without asking each time, where the agent has a setting for that (Cursor's can only allow every `subhub` command). `--ask` leaves that out. For the other agents the command prints the line the user can add; never add it yourself without their OK.
- The change shows in new sessions. Codex needs a restart.
- "needs an update" in the status: `subhub connect <agent>` again.
- `subhub uninstall` takes SubHub out of every agent and off PATH. `~/.subhub` stays, because it holds the sign-ins.

## Accounts
The user runs sign-ins in a terminal: they open a browser.

- Sign in again: `subhub signin <sub>`
- Another Claude account or organization: `subhub signin claude --new --email you@company.com`, then pick the organization in the browser.
- Another Codex account or workspace: `subhub signin codex --new`. Another Antigravity account: `subhub signin gemini --new`. Each gets its own folder in `~/.subhub/accounts`, so the first account's sign-in isn't touched.
- Stop using one: `subhub off <sub>` (also stops its jobs), or `subhub remove <sub>` to forget it. Its sign-in stays.

## What each sub is for
| Command | What it sets |
|---|---|
| `subhub set <sub> use_for "<one sentence>"` | what agents should use it for; they see it at the start of every session |
| `subhub set <sub> model <id>` | the model used for `default` (`subhub models <sub>` lists them) |
| `subhub set <sub> notes "<text>"` | added to every brief for this sub, under 2,000 characters |
| `subhub set notes "<text>"` | added to every brief for every sub, for example an answer style |
| `subhub set order <sub> <sub> …` | which to try first; the rest follow by free usage |
| `subhub on <sub>`, `subhub off <sub>` | whether agents can use it |

Leave out the text to clear a setting. They are kept in `~/.subhub/config.json` (`subhub config` shows it) and apply from the next job.

## From another device
Claude Code, Codex, Cursor and Antigravity each have a remote feature of their own. `subhub remote on <sub>` turns it on for that account. The user then opens that vendor's app or web page anywhere, starts an agent on this computer, and asks it to run `subhub` for them.

- One account is enough to manage all of SubHub on a computer. Do it once on each computer; with the same account they all show in one place.
- `subhub remote` shows which are on and where to open them, `subhub remote off <sub>` turns one off, and `subhub remote pair <codex sub>` gives a new code for the ChatGPT app.
- `--in <folder>` picks the folder. Cursor needs it: a git repository with a remote.
- Run it only when the user asks: whoever is signed in to that account can then start agents on this computer. Claude Code asks a question the first time, so the user runs that one in a terminal.

## Does it work?
- Every real job teaches SubHub whether a sub works, at no cost. A sub at its limit is skipped until its reset time.
- `subhub check [sub…]` tests now: free checks first, then one tiny prompt where those can't tell. That uses a little of the sub's usage, so run it only when the user asks.
- `subhub usage` shows each account's limits and reset times. A Claude account's own sessions count only with `subhub tracking on`, which adds a step to Claude Code's status line; `off` takes it out.
- `subhub update [claude|codex|gemini|cursor] [--dry-run]` updates the agents' own command-line tools. It installs software, so run it only when the user asks.
