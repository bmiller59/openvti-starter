# Agent connect: pair an AI agent with your phone

An experiment for newcomers. You pair the **vta-agent-memory** plugin (the AI agent, running inside Claude Code) with the
**Keyring** phone app against this kit's lab VTA. Then you message the agent from the phone, ask it something in the
terminal, and watch a suggested note arrive for you to accept. When you stop, nothing is left behind: no processes, no
key folders, no temp files. The lab VTA is left alone unless you ask for it to be taken down.

```
 Keyring (phone) <----- mediator (tunnel) -----> agent (plugin, inside Claude Code) ----> lab VTA (this kit, Docker)
   you approve here        pairing + chat            keys live in one run folder            holds the agent's memory
```

## What you need

- The lab VTA with a mediator, from this repo: `npm run up -- --tunnel` (Docker, `cloudflared`, the VTA, VTC and mediator
  images; [docs/MODES.md](../../docs/MODES.md)). **Local mode does not work**: it has no mediator and a phone cannot reach `localhost`.
  The tunnels are public quick tunnels for as long as the lab runs, so use it with made-up data only ([docs/SECURITY.md](../../docs/SECURITY.md) has the details).
- A Keyring phone build with the AI agents screen ("Connect an agent"), on the same account you will link to the lab VTA.
- Claude Code (`claude`) and a way to sign in: an `ANTHROPIC_API_KEY` in your environment, or the login prompt Claude Code shows
  inside the run (the run has its own Claude config folder, so your normal sign-in is not used and not touched).
- `curl`, `tar`, `git`, Node 20+ (the kit's own), Linux or macOS on x86_64 or arm64.
- The plugin binary: the script downloads it. The release and its checksums are pinned in [plugin.pin](plugin.pin), the only place that names a version.

## Steps

All commands run from the repo root. `npm run agent-connect -- <command>` is `examples/agent-connect/agent-connect.sh <command>`.

1. **Start the lab** (once; skip if it is running): `npm ci && npm run images:pull && npm run up -- --tunnel`.
2. **Link your phone to the lab VTA as its administrator.** In Keyring add the lab VTA (its DID is `VTA_DID` in `.env`). Keyring shows
   **Your owner code**. Give it to the lab: `npm run agent-connect:link -- <code>`, and leave Keyring open: it continues by itself. The command
   then prints your phone's long-term DID (Keyring swaps the code for it) and names it as the one HCP requests go to
   ([what linking does](../../docs/phone-sign-in.md#what-linking-does)). Agent connect asks for an administrator phone on purpose; this is a shortcut for the lab only.
3. **Version rule** for the VTA's `[hcp] management_client` line (see [below](#vta-version-note)). The starter's pinned VTA is 0.111.0 (`pins.json`; not re-checked for this line since the 0.100.0 pin: the check below decides): run
   `npm run agent-connect -- vta-config check`; it must say there is no line (a fresh lab has none). Only on a 0.95.x lab, run
   `npm run agent-connect -- vta-config set <the phone's DID>`.
4. **Pair.** `npm run agent-connect -- start --granter-did <the phone's DID>`. The script checks the plugin download against the pinned
   checksum, installs it into the run folder only, adds it to a Claude Code that lives in the run folder, then shows the pairing code (the plugin first asks you to type the VTA's DID again, to confirm it).
   In Keyring: AI agents, Connect an agent, scan the code, type the number the terminal shows, approve. (A Keyring build that reads the newer
   link: add `--d63` instead of `--granter-did`; the phone then names the VTA and the administrator.)
5. **Ask the agent something.** Claude Code opens with the plugin's channel on. Expected (the phone side has not been run for this example): send "Ping 3" from the phone chat and the agent answers "pong 3" by itself;
   then type "Remember that my favourite colour is teal" and "Suggest a note about me for my profile". the suggested note is then expected to show up on the phone (Your profile)
   for you to add or decline. (Suggested notes need the VTA's HCP parts; that is why step 3 matters.)
6. **Stop.** Close Claude Code, or press Ctrl-C, or run `npm run agent-connect -- stop` from any terminal. Add `--down` to `stop` to also
   run `npm run down` (the tunnel lab is not resumable, so that deletes its volumes).

The agent's entry on the lab VTA, and its row in Keyring's AI agents list, stay until you revoke it in Keyring or take the lab down
(`stop --down`). The keys that could use that entry are gone with the run folder.

## What is running, and stopping everything

`npm run agent-connect -- status` changes nothing and lists the run folder, the runner, every process of the run, the lab's containers and what `stop` would do.

| Piece | Where | Ended by |
|---|---|---|
| The runner script and Claude Code | your terminal | closing Claude, Ctrl-C, SIGTERM, SIGHUP, an error: all run the same cleanup |
| The plugin's processes (serve, hooks) | children of Claude Code | the cleanup kills anything carrying the run's marker, even a child its parent left behind |
| Run folder (`$TMPDIR` or `/tmp`, `agent-connect-<uid>`): home, config, **keys**, plugin checkout, Claude's config | one folder, mode 700 | removed by the cleanup and by `stop`; `--keep` leaves it (with the agent's keys and Claude Code's sign-in in it) |
| The lab (Docker, tunnels) | this repo's own commands | `npm run down`, or `stop --down`; never by `stop` alone |

`stop` is safe to repeat and to run from another terminal. It only deletes a folder that carries this example's marker file and is yours. If the runner was killed
with SIGKILL (no cleanup could run), `status` shows the leftovers and `stop` (or the next `start`) removes them. Nothing the run starts writes to your real home folder or keychain:
the run sets `HOME`, the XDG folders, `CLAUDE_CONFIG_DIR` and `VTI_SECURE_STORE=file` to the run folder.

## VTA version note

Agent connect's HCP parts need to know which key is "the phone". Which VTA version you run decides how:

| Lab VTA | `[hcp] management_client` in the VTA's `config.toml` |
|---|---|
| 0.95.x (older labs) | **needed**: `npm run agent-connect -- vta-config set <the phone's DID>`. Without it, a lab with two administrators (the lab's own plus the phone) has no Management Client and HCP requests are refused. |
| 0.97.0 or later (what `pins.json` has on main) | **must not be there**: with the line set the VTA treats it as fixed and refuses to let the phone set it (`fixedByProvider`). `vta-config clear` removes it. `npm run agent-connect:link` sets the phone at the VTA instead. |

This kit's lab never writes that line, so a fresh lab has none; `vta-config` edits the config in the VTA's volume and restarts the VTA.
The version it applies is `pins.json`'s, or `VTA_VERSION` if you run another ([.env.example](.env.example)). `start` runs `vta-config check` and tells you, but pairing itself does not depend on it.

## Options

[.env.example](.env.example) lists them; none is required and nothing in it is secret.

- A different plugin release (for example a fork's): `PLUGIN_REPO` and `PLUGIN_VERSION`. The checksums are then read from that release's own `SHA256SUMS`, which comes from the same place as the binary, so they only catch a damaged download; the script says so.
- `--keep`: leave the run folder (it holds the agent's keys and Claude Code's sign-in, in plain files) so you can look at it; `stop` removes it.
- The agent runs under Claude Code's `serve` with the channel flag (`--dangerously-load-development-channels`), the path used in the plugin's own testing. The headless `daemon --provider` path is not used here.

## Tests

```sh
node --import tsx --test scripts/test/agent-connect.test.ts      # part of npm test
```

The `AC_*` variables the script reads (`AC_ROOT`, `AC_BASE_URL`, `AC_GIT_URL`, `AC_PIN_FILE`) are test hooks: they are ignored unless `AGENT_CONNECT_TEST=1`.
They run the script against fake binaries (plugin, `claude`, `npm`, `docker`) in a temporary folder: checksum and commit refusal, Ctrl-C, SIGTERM, SIGHUP, a SIGKILLed runner,
`stop` twice, `--keep`, `--down`, the version rule, and that no process or file is left. No network, Docker or phone.

## What was and was not checked

Checked: the script's start and shutdown paths against fakes (the tests above); the link helper's grant and list, and the `vta-config` edit and restart, against a real 0.95.0 VTA
in local mode (it started healthy with the line set; the lab was removed afterwards); the pinned checksums against the upstream release's `SHA256SUMS`.

Not checked: a tunnel-mode run, the phone side (Keyring's screens, the scan, the number, the suggested note), a real Claude Code session with the plugin, a 0.97.0 lab end to end,
macOS, and shellcheck. The Keyring wording above comes from Keyring's agent-connect plan and may differ in your build.
