# SubHub (alpha)

SubHub gives any AI agent on your computer sub-agents that run on your other AI subscriptions. Your agent knows which ones you have and what each is good at, and starts one by itself when a task suits it, or when you ask.

> **Alpha.** SubHub is early and changes often. Commands, settings and file locations may change between versions.
> - It's developed and used on macOS. Linux and Windows are covered only by an automated test against stand-in CLIs.
> - Only Claude Code and Codex have been tried with the real program. See [Connect an agent](#connect-an-agent).
> - Subs run with full access and no approval prompts.
>
> Try it on a machine and accounts you can afford to have go wrong, and please [report problems](https://github.com/PrimeNexes/SubHub/issues).

You pay for several AI subscriptions: a second Claude account, a team and a personal organization on one email, Codex, Cursor, Antigravity (Gemini), a local Ollama. SubHub calls each of them a **sub**. The agent you're working in can hand any of them a task:
- a second opinion from another model family
- a 900-page PDF for a 1M-token model
- parallel side work
- carrying on after a usage limit

It runs on **macOS, Linux and Windows**. One Node.js file, `subhub.mjs`, does the work, using only Node's built-in modules. There's no server and no daemon: state is plain files in `~/.subhub`, and a background job is one process that ends with the job.

## Install

You need [Node.js](https://nodejs.org) 18 or newer (on Windows: `winget install OpenJS.NodeJS.LTS`).

**macOS and Linux:**

```sh
curl -fsSL https://raw.githubusercontent.com/PrimeNexes/SubHub/main/install.sh | sh
```

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/PrimeNexes/SubHub/main/install.ps1 | iex
```

This installs the `subhub` command and finds the AI accounts you're signed in to. If your terminal can't find `subhub` afterwards, run the line the installer prints at its end. **It connects no agent by itself.** It lists the ones it found, and you pick:

```sh
subhub connect claude codex
```

To do both in one go, name the agents (or `all`) in `SUBHUB_CONNECT`:

```sh
curl -fsSL https://raw.githubusercontent.com/PrimeNexes/SubHub/main/install.sh | SUBHUB_CONNECT=claude,codex sh
```

```powershell
$env:SUBHUB_CONNECT = 'claude,codex'; irm https://raw.githubusercontent.com/PrimeNexes/SubHub/main/install.ps1 | iex
```

To update SubHub, run the installer again. It also updates the agents you connected.

## Connect an agent

`subhub connect <id…>` writes one sub-agent, called `subhub`, in that agent's own format and folder. The agent lists it next to its built-in sub-agents. `subhub connect all` connects every agent found on this computer. Start a new session to see the change (restart Codex).

**Agents use it on their own.** The sub-agent's description tells the agent to start it without being asked for a second opinion, a very long document, PDFs and images, web research, parallel side work, or when its own usage runs low, and to keep small steps to itself. It also names your subs and what each is for, so the agent knows them from the start of a session. SubHub keeps that list current when you add, remove, turn on or off, reorder or describe a sub; sessions that are already open keep the old one. The agent still makes the final decision. To steer it, change what a sub is for (`subhub set <sub> use_for "…"`) or turn it off (`subhub off <sub>`).

| Agent | Id | File | Runs `subhub` without asking? |
|---|---|---|---|
| Claude Code | `claude` | `~/.claude/agents/subhub.md` | Yes, entries in `~/.claude/settings.json` |
| Codex | `codex` | `~/.codex/agents/subhub.toml` | Yes, `~/.codex/rules/subhub.rules` |
| Cursor | `cursor` | `~/.cursor/agents/subhub.md` | Yes, entries in `~/.cursor/cli-config.json` |
| Antigravity | `gemini` | `~/.gemini/config/agents/subhub.md` | Yes, entries in `~/.gemini/antigravity-cli/settings.json` |
| OpenCode | `opencode` | `~/.config/opencode/agents/subhub.md` | Yes, set in the same file |
| GitHub Copilot (CLI and VS Code) | `copilot` | `~/.copilot/agents/subhub.agent.md` | CLI: if you start it with a flag |
| Gemini CLI | `gemini-cli` | `~/.gemini/agents/subhub.md` | Yes, `~/.gemini/policies/subhub.toml` |
| Grok Build | `grok` | `~/.grok/agents/subhub.md` | If you add a line |
| Factory Droid | `droid` | `~/.factory/droids/subhub.md` | If you add a rule. Until then Droid refuses its commands |
| Qwen Code | `qwen` | `~/.qwen/agents/subhub.md` | Yes, entries in `~/.qwen/settings.json` |
| Kiro | `kiro` | `~/.kiro/agents/subhub.json` | If you add two rules |
| Kimi Code | `kimi` | `~/.kimi-code/agents/subhub.md` | No, it asks the first time |
| Goose | `goose` | `~/.goose/agents/subhub.md` | Up to Goose's own settings |
| Kilo Code | `kilo` | `~/.config/kilo/agents/subhub.md` | Yes, set in the same file |
| Devin | `devin` | `~/.config/devin/agents/subhub.md` | If you add a line |
| Auggie | `auggie` | `~/.augment/agents/subhub.md` | If you add a rule |
| Junie | `junie` | `~/.junie/agents/subhub.md` | If you add a rule |
| Cline | `cline` | `~/.cline/agents/subhub.yaml` | Up to Cline's own settings |
| Amp, Crush, Pi, Warp, Zed | `shared` | `~/.agents/skills/subhub/SKILL.md` (a skill: these take no sub-agents from you) | Up to each agent's own settings |

- **"Yes"** means `connect` adds the entry. It covers `subhub list`, `ask` and `job` (in Codex also `models` and `usage`). On Windows, Codex still asks before each `subhub ask` (its rules can't allow a brief that comes from PowerShell), Qwen Code asks before it writes the brief to a file, and Claude Code may ask when it uses PowerShell instead of Git Bash. Cursor's setting can't be narrowed, so it allows every `subhub` command. For Cursor and Antigravity it goes in the settings of their command-line tools, so their apps may still ask. `subhub connect <id> --ask` leaves the entry out, so the agent asks you each time.
- **"If you add"** means SubHub won't edit that setting. `connect` prints the exact line to add.
- `subhub connect <id> --show` prints everything it would write, and writes nothing.
- Claude Code, Codex, Cursor and Antigravity also get two skills: `subhub` (using subs) and `subhub-config` (setup). The `cursor-agent` command doesn't read personal sub-agents, so there the `subhub` skill does the job.
- If you moved an agent's folder with its own variable, such as `CODEX_HOME` or `XDG_CONFIG_HOME`, SubHub follows it; the Mac app reads those variables from your zsh or bash profile. Claude Code's files always go in `~/.claude`. On Windows, Devin's folder is `%APPDATA%\devin`.

**What has been tested.** Only Claude Code and Codex have been tried with the real program. The other formats follow each vendor's documentation as of December 2026 and are untested there. Sessions that run in a vendor's cloud can't use SubHub with any agent, because SubHub and your sign-ins are on this computer.

### What it never does

- It adds no hooks and no always-on rules, and writes nothing in `CLAUDE.md` or `AGENTS.md`.
- It doesn't touch your status line, unless you turn on [usage tracking](#usage-resets-and-planning).
- It never overwrites or deletes a sub-agent, skill or rules file it didn't write. Its own carry a "Written by SubHub" line. If you already have a sub-agent called `subhub`, it stays, and `connect` tells you.
- Updates don't undo your edits to its files. Connecting that agent again restores the standard version and keeps yours as `<file>.subhub-backup` (then `-2`, `-3`…).
- The first time it changes one of your settings files, it saves a copy as `<file>.subhub-backup`.

### Disconnect and uninstall

```sh
subhub disconnect claude     # or several, or all
subhub uninstall
```

`uninstall` takes SubHub out of every agent and off your PATH. `~/.subhub` stays, because it holds your settings, job history and the accounts you signed in through SubHub. Delete that folder to remove them too.

### Other ways to get it

- **As a Claude Code plugin:** `/plugin marketplace add PrimeNexes/SubHub`, then `/plugin install subhub@subhub`. The sub-agent is then called `subhub:subhub`, and the two skills come with it. A plugin's files are the same for everyone, so its description can't name your own subs: there the `subhub` skill has the agent run `subhub list`. You still need the installer above for the `subhub` command. Then run `subhub connect claude`: it sees the plugin, writes no files of its own and adds only the permission entries. Keep both at the same version: `subhub status` warns you when they differ. The next `subhub install` or `connect claude` replaces an older plugin with the files; a newer one stays.
- **Only the skills, for any agent that reads [Agent Skills](https://agentskills.io):** `npx skills add PrimeNexes/SubHub`. You need the installer here too. SubHub counts these copies as yours, so it won't update or remove them.

### Upgrading from 0.10 and older

Older versions pushed agents towards subs with a hook and always-on rules. Now only the sub-agent's own description (and the skill) does that. Run the installer again and it removes:
- the always-on rule in `CLAUDE.md` and in Codex's and Antigravity's `AGENTS.md` (the rest of each file stays as it was)
- the redirect hook and its settings
- the status line step, unless you had set `"statusline": true`
- the broad permission rules, such as `Bash(subhub *)`
- the old plugin in Claude Code, Codex and Antigravity, and the skill folders it copied (your own files in them stay)

Agents that were connected stay connected, with the new files. If SubHub can't remove an old plugin, it tells you to do it in that agent.

## Use it

Ask any connected agent in plain words, or let it decide:

- "Have my other Claude account review this diff."
- "Use gemini-1 to summarise docs/spec.pdf."
- "Ask Codex for a second opinion on the race in worker.go, report only."

**The sub-agent** only relays. It passes the task on word for word, waits, and returns the sub's answer, the list of changed files and a job id. The relay itself uses a little of your own agent's usage; in Claude Code it runs on Haiku with only a shell tool (Bash, or PowerShell on Windows without Git Bash). The first line of its task can say where to send it:

| First line | What happens |
|---|---|
| `use: <sub> [model]` | runs on that sub |
| `continue: <job id>` | a follow-up in the same conversation |
| anything else | `auto`: SubHub picks a sub |

`auto` takes the first ready sub, by your order and then by free usage. It prefers one with room for another job. It never picks the account you're working on, or an Ollama model that can't use tools. When none is ready, it fails with exit 7. If the sub it picked turns out to be at its limit, out of credits or signed out, the sub-agent tries `auto` once more. If no sub finished the task, it answers `SUBHUB_FAILED` with the reason and any files that were changed. Your agent then does the task another way, or continues the job if it only ran out of time.

Goose and Cline give a sub-agent only a few minutes. There, a longer job goes on in the background, and the answer names the command that collects it.

**The command** does the same directly, for you, for scripts, or for an agent that wants more control:

```sh
subhub list                          # ready subs, what each is for, free usage, models
subhub ask <sub|auto> <model|default> <<'SUBHUB_BRIEF_END'
<self-contained brief>
SUBHUB_BRIEF_END
```

`--in <folder>` runs the sub in another folder. `--brief-file <file>` reads the brief from a file. It can also come in on stdin (`make-brief | subhub ask …`): SubHub waits up to 60 seconds for it to begin (`SUBHUB_STDIN` seconds).

## Jobs, progress and follow-ups

Every `subhub ask` is a job with a short id, kept in `~/.subhub/jobs/<id>/` for 7 days: its metadata, the brief, a progress log, raw output and the answer. A foreground ask prints only the answer; one stderr line names the job.

| Command | Does |
|---|---|
| `subhub ask --bg gemini-1 default <<'SUBHUB_BRIEF_END'` … | starts the job in the background and prints its id at once |
| `subhub job wait 3f9a2c 600` | waits up to 600 seconds, then prints the answer (or the status, exit 14, if it's still running) |
| `subhub job 3f9a2c` | state, elapsed time, last activity, last progress lines, whether it can be continued |
| `subhub job tail 3f9a2c 40` | the last 40 progress lines |
| `subhub job result 3f9a2c` | the answer and the files that changed |
| `subhub job stop 3f9a2c` | stops it and everything it started |
| `subhub jobs` | running and recent jobs (`--json` for scripts) |
| `subhub ask --continue 3f9a2c "Now add tests"` | a follow-up in the same conversation: same sub, account and folder (`--model` switches model, `--bg` works too) |

**Progress.** SubHub runs each CLI in its documented streaming mode and turns the events into short timestamped lines:

| Sub | Stream | Continue |
|---|---|---|
| Claude Code | `claude -p --output-format stream-json --verbose` | `--resume <session_id>` |
| Codex | `codex exec --json` | `codex exec resume <thread_id>` |
| Cursor | `cursor-agent -p --output-format stream-json` | `--resume <session_id>` |
| Antigravity | `agy -p --output-format stream-json` | `--conversation <conversation_id>` |
| Ollama | SubHub's own agent loop logs each step and tool call | the conversation saved in the job folder |

SubHub checks each CLI's `--help` for these flags. A CLI without them runs in plain mode: stdout is the answer, stderr lines are the progress. `SUBHUB_PLAIN=1` turns streaming off. A job can be continued after it finishes, times out, stalls or is stopped, as long as a session id was captured; otherwise `--continue` fails with exit 11 instead of starting fresh. A job whose runner died (reboot, kill) shows as interrupted.

**Stalls.** Every brief tells the sub to run commands in the foreground, because nobody collects background tasks in a headless run. If a sub shows no activity for 15 minutes (`SUBHUB_IDLE` seconds, `0` turns it off), SubHub stops it as stalled (exit 12). A line that only repeats doesn't count as activity. 15 minutes is longer than one long command: Claude Code's Bash tool stops a command at 10 minutes.

## Accounts

`subhub status` shows every sub, every agent, and accounts found on this computer that aren't signed in yet.

| Provider | How SubHub finds accounts |
|---|---|
| Claude Code | The default sign-in; every `~/.claude-*` folder; `~/.subhub/accounts/claude-*`; any `CLAUDE_CONFIG_DIR` in your shell profile. One email with personal and team organizations becomes two subs. |
| Codex | `~/.codex`, `~/.subhub/accounts/codex-*` and any `CODEX_HOME` in your shell profile |
| Cursor | Its signed-in account |
| Antigravity | Its signed-in Google account and `~/.subhub/accounts/gemini-*` |
| Ollama | Its models, while Ollama is running |

To sign an account in again: `subhub signin <sub>`. To add one, run one of these in a terminal (they open a sign-in):

```sh
subhub signin claude --new --email you@company.com   # then pick the organization in the browser
subhub signin codex --new
subhub signin gemini --new
```

**More than one Codex account.** Pick the ChatGPT account or workspace in the browser. SubHub skips duplicates. Each new account gets its own `CODEX_HOME` in `~/.subhub/accounts/codex-N`, with a separate configuration and [file-based credential storage](https://developers.openai.com/codex/auth/#credential-storage). Your default `~/.codex` sign-in and settings aren't touched. Keep the new folder's `auth.json` private.

**More than one Antigravity account.** `agy` keeps one sign-in per computer, in the system keyring. A second Google account gets its own folder, `~/.subhub/accounts/gemini-N`. SubHub runs `agy --gemini_dir <folder>` and makes agy keep that sign-in in a file there instead of the keyring. After the sign-in it checks that the first account's keyring entry is unchanged (macOS: its modified date, never its contents) and that gemini-1 still reports its own email. Models, usage, runs and follow-ups of each account all use its own folder.

## From anywhere, and on several PCs

Claude Code, Codex, Cursor and Antigravity each have a remote feature: you start and steer an agent on your computer from their app or web page. SubHub turns it on for the account you choose:

```sh
subhub remote on claude-1       # or several, or all
subhub remote                   # which are on, and where to open them
subhub remote off claude-1
```

Then, on your phone or another PC, open that account's app, pick the computer and ask in plain words: "Which subs are at their limit?", "Turn claude-2 off", "Have codex-1 review ~/code/app". The agent runs on the computer you picked, so it runs `subhub` there.

**Several PCs:** install SubHub and run `subhub remote on` on each one. With the same account on each, one app shows them all. One account is enough to manage all of SubHub on a computer, including the other accounts.

| Account | Turns on | Open it at | Needs |
|---|---|---|---|
| Claude Code | [Remote Control](https://code.claude.com/docs/en/remote-control) | claude.ai/code, or the Code tab of the Claude app | A Pro, Max, Ultra, Team or Enterprise plan. It asks you once, in a terminal |
| Codex | [`codex remote-control`](https://learn.chatgpt.com/docs/developer-commands), which OpenAI marks experimental | Remote in the ChatGPT app, with the pairing code SubHub prints | A recent Codex CLI. On a Mac or Windows PC, OpenAI's documented way is the ChatGPT desktop app |
| Cursor | [My Machines](https://cursor.com/docs/cloud-agent/self-hosted/my-machines) | cursor.com/agents, under "Run in" | `--in <folder>`: a git repository with a remote. It works only for that repository |
| Antigravity | [Remote Control](https://antigravity.google/docs/remote-control/) | antigravity.google.com, or the Antigravity app | The default sign-in: there is one connection per computer. Not for Gemini Enterprise |

Ollama has no such feature. Use any other account to reach its computer.

**Good to know:**
- Whoever is signed in to that account can start agents on this computer. Turn it on only for accounts that are yours, and use two-step sign-in.
- The connection runs through the vendor, under its terms. SubHub opens no port and runs no server of its own.
- The computer has to be on, awake and online. After a restart, turn Claude Code, Codex and Cursor on again; Antigravity starts with your sign-in.
- Without `--in`, Claude Code starts in `~/.subhub/remote`, which has a short note that tells the agent how to manage SubHub.
- There is no page that shows all PCs' settings side by side: you ask the agent on each one.
- A sub can't turn this on. Your agent asks you first (except in Cursor, whose entry covers every `subhub` command).
- **What has been tested:** turning each one on and off against stand-ins. With the real Claude Code and Codex, only that a refusal is reported properly. A real connection hasn't been tried yet.

## Settings

```sh
subhub set <sub> use_for "<one sentence>"   # what agents should use it for
subhub set <sub> model <id>                 # what "default" means (subhub models <sub> lists them)
subhub set <sub> notes "<text>"             # added to every brief for this sub
subhub set notes "<text>"                   # added to every brief for every sub, such as an answer style
subhub set order <sub> <sub>                # which to try first (nothing: by free usage)
subhub on <sub>
subhub off <sub>
subhub remove <sub>                         # forget it; its sign-in stays
```

Leave out the text to clear a setting. Settings are in `~/.subhub/config.json` (`subhub config` prints it). You can also ask Claude Code, Codex, Cursor or Antigravity to change them, with the `subhub-config` skill.

Off means off: `subhub ask` refuses an off sub (even with `--force` or `--continue`), `subhub list` tells agents not to use it, `auto` and `subhub check` skip it, and its running jobs are stopped. A stopped job can be continued once the sub is on again.

## macOS app (optional)

`SubHub.app` is a window onto the same engine. Its first page shows your agents, your accounts and the connections between them, with a switch for each. Every agent has a page with what it may do without asking and exactly which files SubHub wrote. Every account has a page with its limits, sign-in, order, model and what it's for. Activity shows each task with its progress or answer.

![The Connections page: five connected agents on the left, five accounts with their limits on the right](docs/mac-app.png)

Download the `.dmg` from the [releases page](https://github.com/PrimeNexes/SubHub/releases). It needs macOS 14 or newer. The app isn't notarized by Apple, so the first time macOS blocks it: open System Settings, Privacy & Security, and choose Open Anyway. Or build it with Xcode:

```sh
xcodebuild -project SubHub.xcodeproj -scheme SubHub -configuration Release -derivedDataPath build clean build
```

## Usage, resets and planning

SubHub tracks each account's limit windows (5-hour, weekly, per model group): how much is used and when it resets. Agents can use this to plan how many jobs to run at once, and which sub's free usage expires soonest. It never sends a prompt for this.

| Sub | Where usage comes from |
|---|---|
| Claude Code | the `rate_limit_event` in every `subhub ask` run. SubHub also learns how much of the 5-hour window one job uses |
| Claude Code (the account you work on) | only with `subhub tracking on`, see below |
| Codex | `codex app-server` `account/rateLimits/read`, and `rate_limits` in `codex exec --json` runs |
| Antigravity | `agy -p /quota --output-format json` (no tokens), per model group |
| Cursor, Ollama | not reported: ranked after subs with known usage |

`subhub usage [--json] [--refresh]` prints it. `subhub list` sorts subs by it (after your own order), shows free slots, and tells the calling agent when its own account is near a limit or about to reset with room left.

**Tracking** is off by default. `subhub tracking on` adds a step to Claude Code's status line that records the limits of the account you work on (Pro and Max), then runs your own status line command unchanged. `subhub tracking off` takes it out.

## Which subs actually work

Signed in isn't the same as working. SubHub keeps a health record for each sub: **working**, **at its usage limit** (with the reset time when the CLI names one), **out of credits or no plan**, **not authorised for headless runs**, **failing** (with the CLI's last error line), or **unknown** (not checked yet).

- **Every real `subhub ask` updates it, for free.** This is the main source in daily use.
- **`subhub list`** shows only working and unknown subs as ready. The rest go under "Not ready" with the reason. After its reset time a sub counts as unknown and is tried again; an unrecognised failure is retried after 30 minutes, and a limit with no reset time after an hour.
- **`subhub ask`** to a sub that is out of credits, or at its limit with the reset still ahead, fails at once with **exit 9** and the reason. `--force` tries anyway.
- **`subhub check [sub…] [--json]`** tests all subs, or the named ones, now. Free checks come first, and a test prompt only where those can't prove the sub works. It never tests the account you're running as.

| Sub | Free checks (no prompt, no usage) | Test prompt still needed? |
|---|---|---|
| Claude Code | `claude auth status` | yes, on `haiku` |
| Codex | `codex login status`, then `account/read` and `account/rateLimits/read` from `codex app-server` | only if it gives no rate limits |
| Cursor | `cursor-agent status`, `--list-models` | yes, on `auto`: `status` can say logged in while headless runs are refused |
| Antigravity | `agy models`, `/quota` | yes, on the cheapest Flash model, unless `/quota` shows a used-up limit |
| Ollama | `/api/tags`, `/api/show`; `https://ollama.com/api/balance` for cloud credits when `OLLAMA_API_KEY` is set | only for cloud-only setups without `OLLAMA_API_KEY` |

**What a check costs.** A test prompt is one tiny prompt ("Reply with exactly one word: PONG") on the sub's cheapest model, in an empty temporary folder, with a 75-second limit. Only `subhub check`, `subhub list --refresh` and `subhub install --check` send one.

The messages SubHub recognises are one table in `subhub.mjs` (`HEALTH_PATTERNS`), easy to extend. Anything else counts as failing.

## Updating the agent CLIs and model lists

`subhub update` runs each CLI's own update command (`claude update`, `codex update`, `agy update`, `cursor-agent update`), shows old and new versions, then re-reads the model lists and names new or removed models.

```sh
subhub update                 # all of them
subhub update claude agy      # some
subhub update --dry-run       # what would run, and current versions
```

It skips a CLI while one of its subs has a job running; `--force` updates anyway. If an update fails because the CLI came from a package manager, it prints the right command (`brew upgrade …`, `npm install -g …@latest`). Ollama updates itself. `subhub update` never runs on its own.

Claude's aliases (`opus`, `sonnet`…) always run the newest model; `subhub models <sub>` shows what each one last ran as.

## What keeps it safe

- **Each sub stays the account it was first signed in as.** If its sign-in changes, for example after a `/login` somewhere else, it stops (exit 10) until you sign it in again.
- **An agent never gets its own account as a sub** (exit 6). SubHub recognises this from Claude Code, Codex, Cursor and Antigravity.
- **Subs use their own sign-in, never the caller's.** SubHub drops the caller's session and token variables before starting a sub.
- **Subs run with full access, in the folder you call from.** The brief says what a sub may change. After each run in a git repo, SubHub lists the files that changed.
- **Nothing starts by itself.** SubHub never signs in, starts Ollama or downloads a model on its own. It spends a sub's usage only when you or an agent ask it to, or for the test prompts above.
- **There's a loop guard,** so a sub can't delegate further. Every run has a 30-minute timeout (`SUBHUB_TIMEOUT` seconds). When a run times out or stalls, SubHub stops its whole process tree.

## Ollama

SubHub talks to Ollama's API (`OLLAMA_HOST`, local or remote), not `ollama run`. It reads each model's capabilities from `/api/show`:

| Model reports | SubHub does |
|---|---|
| `tools` | Runs the model as a full agent: read, edit and write files, list folders, run commands, plus Ollama `web_search`/`web_fetch` when `OLLAMA_API_KEY` is set |
| `vision` | Attaches image files named in the brief |
| `audio` | Transcribes `.wav` files named in the brief (`/v1/audio/transcriptions`) |
| `thinking` | Turns thinking on (`SUBHUB_OLLAMA_THINK=low\|medium\|high\|false` to change it); only the answer is returned |
| context length | Raises `num_ctx` to the model's maximum, capped by `SUBHUB_OLLAMA_CTX` (default 65536); Ollama's default is much smaller |
| cloud (`:cloud`) | Lists and uses it through your signed-in Ollama server |

`subhub ollama [--model M] [task]` works the other way round: it runs a local model as an agent that can hand work to your other subs. Without a task it opens a chat.

## Repo layout

```
.claude-plugin/marketplace.json   Claude Code marketplace
.agents/plugins/marketplace.json  Codex marketplace
plugins/subhub/
  .claude-plugin/plugin.json      Claude Code plugin
  .codex-plugin/plugin.json       Codex plugin (skills only)
  plugin.json                     Antigravity plugin
  agents/subhub.md                the sub-agent, as Claude Code gets it
  skills/subhub/SKILL.md          using subs (Agent Skills format)
  skills/subhub-config/SKILL.md   settings and setup
  bin/subhub.mjs                  the engine; its HARNESSES table holds every agent's format
  bin/subhub, bin/subhub.cmd      launchers for macOS/Linux and Windows
test/safety.mjs                   fast checks for lost data and wrong accounts (seconds)
test/smoke.mjs                    test against stand-in CLIs and a stand-in Ollama (CI: macOS, Linux, Windows)
install.sh, install.ps1           one-line installers (macOS/Linux, Windows)
SubHub/, SubHub.xcodeproj         optional macOS app
```

## Requirements

macOS, Linux or Windows with Node.js 18+. Each subscription you want as a sub needs its command-line tool, signed in (`claude`, `codex`, `cursor-agent`, `agy`), or a running Ollama. On a Mac, the tools inside the Claude and ChatGPT or Codex apps count too. Each sub's usage counts against that subscription. Check each provider's terms on scripted use and on using several accounts.

MIT licence.
