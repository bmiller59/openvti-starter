# All commands

Part of the [docs index](README.md). Every root `npm run` script, grouped by who needs it. Any script prints its own usage with `--help`
(`npm run hello -- --help`). The groups are a naming convention in this page rather than a prefix in the script names, so older notes and
muscle memory keep working; a test fails if a script is missing from this page.

## One command per kind of work

Each starts only what that work needs ([the table](../README.md#what-do-you-want-to-build) says what that is). Local first, then real phone.

| Start | Stop | For |
|---|---|---|
| `npm run start:hcp` | `npm run stop:hcp` | HCP consent, your terminal as the phone |
| `npm run start:oidc` | `npm run stop:oidc` | "Sign in with your VTA", scripted wallet |
| `npm run start:vta` | `npm run stop:vta` | A VTA only |
| `npm run start:vtc` | `npm run stop:vtc` | A VTA and a VTC |
| `npm run start:oidc-phone` | `npm run stop:oidc-phone` | Sign-in from a real phone, over public tunnels ([phone-sign-in.md](phone-sign-in.md)) |
| `npm run start:hcp-phone` | `npm run stop:hcp-phone` | HCP from a real phone, over public tunnels ([run-book](hcp-step-5-run-book.md)) |

The pieces behind them: `phone:oidc` (the whole real-phone sign-in stack), `oidc:allow -- <did>` (let a person into the
running provider; `-- list` shows who is allowed), `hcp:kit` (clone and build the developer kit and install the school sites).

## The developer kit's examples (Python, TypeScript)

`kit:oidc -- python|typescript` (the kit's sign-in example in a browser; after `start:oidc`), `kit:hcp -- python|typescript [show|confirm|down]` (the kit's memory example; with `start:hcp` running in another terminal). Guide: [developer-kit.md](developer-kit.md).

## Everyday (hour one)

| Command | Does |
|---|---|
| `npm run setup` | Build the images your mode needs and that are not built yet (local: VTA + VTC; `-- --tunnel` adds the mediator; `-- --no-vtc` leaves the VTC out). Prints a time estimate, warns about low memory, reports the time each took. The fallback when you do not pull the prebuilt images (`npm run images:pull`); built images get `<ref8>`, `<version>-<ref8>` and `:local` tags ([IMAGES.md](IMAGES.md#image-names-and-tags)) |
| `npm run doctor` | Is this machine ready: Node, Docker, memory, ports, images (a missing one: the exact local build command first, with its time), VTI checkout, mode. `up` runs the blocking checks first |
| `npm run up` | Start the stack for the current mode (keys, VTA, optional VTC, an app context and credential in `.env`) |
| `npm run down` | Stop it and keep the data (tunnel mode: also deletes its volumes, which cannot be reused) |
| `npm run reset` | Stop everything (tunnels too), delete volumes and `.vta/`, remove the keys the kit wrote to `.env`. Works in every mode; lines you added to `.env` stay |
| `npm run hello` | The checkpoint: discover, authenticate, one signed call |
| `npm run new -- my-app --from hello-web\|hello-node` | Copy a minimal template to `apps/my-app` (git-ignored) and install it; prints the command that runs it. `npm run new` lists the starting points |
| `npm run vta:call -- <task> [json]` | Call any Trust Task as your app identity (no argument lists them; invalid JSON is reported, not a stack trace) |
| `npm run vta:call -- --search memory` / `--schema vta/memory/put/0.1` | Only the tasks whose name contains a word / a task's request and response fields (offline, from the bindings in `node_modules`) |
| `TRACE=1 <command>` then `npm run trace` | Record every client call (VTA and VTC REST, TSP ping) to `.vta/trace.jsonl`, then show them one per line: time, client, task, outcome, ms, who to whom, id. `-- --follow` keeps printing, `--json` for raw, `--clear` deletes. Payloads and keys are never logged |
| `npm run repl` | A Node REPL with `vta` (authenticated), `vtc`, `call(slug, payload)`, `tasks(words)` and top-level await |
| `npm run vtc:hello` / `vtc:join` / `vtc:approve` / `vtc:status` | Community: read the join manifest / apply / admin approves / where do I stand |
| `npm run rooms:status` | Data rooms: membership, offers, and the one command to run next ([ROOMS.md](ROOMS.md)) |
| `npm run rooms:list` / `rooms:accept -- <room DID>` | Data rooms: the offers and held rooms / join from an offer (open: the accept; sealed, as a persona: stores the room's credentials in the VTA, then key-package, accept, welcome; safe to repeat) |
| `npm run rooms:note -- <room DID> "Title" "body"` (`--id <note id>` saves a new version) / `rooms:upload -- <room DID> <file>` / `rooms:search -- <room DID> "words"` (`--names` for file names) / `rooms:download -- <room DID> <item id> [out]` | Data rooms: notes, files, search, and a download whose SHA-256 is checked. Sealed rooms take files up to 32 KiB; add `--app` to act as the app `did:key` when `ROOM_PERSONA` is set ([ROOMS.md](ROOMS.md)) |
| `npm run rooms:info -- <room DID>` / `rooms:post -- <room DID> "text"` (`--name`, `--avatar <image>`) / `rooms:read -- <room DID>` | Data rooms: tier, epoch and limits / post a chat message (`--markdown`, `--name`) and read it back / print the history (`--follow` keeps watching). `ROOM_ID` in `.env` replaces the argument |
| `npm run rooms:persona -- setup` (or `create`\|`use <did>`\|`join`\|`status`) | Sealed rooms need a persona DID the VTA holds: `setup` mints one (admin key) and applies to the community as it. Saves `ROOM_PERSONA`, which every `rooms:*` command then acts as ([ROOMS.md](ROOMS.md)) |
| `npm run agent-connect -- start\|stop\|status\|vta-config` / `agent-connect:link -- <code>\|name\|list` | `MODE=tunnel`: pair the vta-agent-memory plugin with the Keyring phone app, with a clean start and stop; link the phone to the lab VTA as administrator and as the key HCP requests go to ([examples/agent-connect](../examples/agent-connect/README.md)) |
| `npm run tsp:ping` / `tsp:listen` | `MODE=tunnel`: TSP ping and pong / receive the credential frames the VTC pushes |
| `npm run tsp:peer-push` | `MODE=tunnel`, live check: the default `did:peer:2` applicant receives its credential over TSP with no ping first (listener, join, approve, status; ignores `VTC_APPLICANT=did:key` in `.env`; docs/MESSAGING.md) |

## Community (VTC), more

`vtc:profile` (what a member can read), `vtc:withdraw` (withdraw the open request), `vtc:leave -- --yes`, `vtc:refusals` (the same calls as a stranger and as you).

## The two demos (OIDC sign-in and HCP)

`oidc:up` (opt-in: starts the OIDC provider beside the VTA), `oidc:down`, `demo:check` (smoke test of both flows against the running stack), `demo:browser` (the OIDC sign-in in a real browser, your terminal as the phone), `demo:hcp` (the school sites against a lab VTA and mediator, your terminal as the phone): [two-use-cases.md](two-use-cases.md).
`apps:up`, `apps:check`, `apps:down` (oauth2-proxy, Grafana and Gitea signing in through the OIDC provider): [third-party-apps.md](third-party-apps.md).

## Roles, approvals, security

`roles:matrix`, `roles:personas -- create <name> <role>` ([ROLES.md](ROLES.md)); `approvals:setup`, `approvals:demo`, `approver` ([APPROVALS.md](APPROVALS.md));
`security:check`, `recipe:backend-signer`, `recipe:webcrypto-key` ([SECURITY.md](SECURITY.md)).

## Plumbing (called by `up`, rarely by hand)

`vta:keygen` (mint the admin key), `vta:provision -- <context>` (a new context and app identity; `ENV_FILE=.env.x` keeps several), `vtc:up` (VTC hand-off),
`vta:logs` and `vtc:logs` (follow the VTA or VTC log), `tunnel:probe` (re-run the tunnel checks).

## Organiser

`pins:update [-- --apply --log]` (dry run by default: propose the newest upstream VTA/VTC release pins; refuses on a dirty tree, split commits, a missing tag or a downgrade; [PINS.md](PINS.md#advancing-never-automatic)), `pins:verify [-- --plan] [-- --images build|pull|auto]` (the live Docker gate after a pin change; prints a PINS_LOG line only if everything passes; CI runs it as the `pins-gate` check: [PINS.md](PINS.md#the-gate-in-ci)), `images:pull [vta|vtc|mediator|oidc-provider|did-host|all]` (pull the prebuilt images by pinned digest and tag them locally `<ref8>` and `<version>-<ref8>`, never `:local`; [IMAGES.md](IMAGES.md#image-names-and-tags)), `images:build [vta|vtc|mediator|oidc-provider|did-host|all|needed]`, `images:export` / `images:import -- file.tar` (share the images you built with another machine, no registry; [IMAGES.md](IMAGES.md)), `images:verify [vta|vtc|mediator|all]` (`-- --local` for your own build) and `images:compare` ([VERIFY.md](VERIFY.md)), `clean` / `clean:dry` (reclaim disk: superseded images, the build cache, orphan source exports, image tars; a dry run unless `-- --apply`; [IMAGES.md](IMAGES.md#reclaiming-disk)), `pins:check` ([PINS.md](PINS.md)); `farm:setup`, `farm:check`, `farm:probe`, `farm:canary` ([FARM.md](FARM.md), [EVENT.md](EVENT.md)).

## Maintainer

`typecheck`, `test`, `check:generic` (`-- --history` also scans commits; without a `.git` folder, such as a ZIP download, it scans the files and skips the history), `check:docs`, and the live tests `test:roles`, `e2e`, `tsp:ping:browser`
(need a running stack and, for the last two, Chromium; not part of `npm test`).

## Old names (aliases)

`vta:up` is `up`, `vta:down` is `down`, `vta:reset` is `reset`.
