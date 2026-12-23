# Demo schools: HCP consent

Two made-up schools, each a small web site, that show **HCP (Human Context Protocol)** consent: a site asks your
VTA, through your phone (Keyring), to read part of your profile, and fills its form from what you approve.

| Site | URL | Asks to read |
|---|---|---|
| Round Rock High School, transfer enrollment | http://localhost:8788/ | name, grade, courses |
| Riverside STEM Academy, Summer Robotics Program | http://localhost:8789/ | name, grade, activities, awards |

Each one asks for 2 hours (7200 s) and says why ("Transfer enrollment: your name, grade and courses", "Summer
program application: your name, grade, activities and awards"). The schools, the people and the data are made up.

## How the sites work

Each site is a front end only. When a visitor presses **Fill with Keyring**, the site starts a short-lived
`vta-agent-memory hcp connect` process for that visit ([hcp-site/session.mjs](hcp-site/session.mjs)). That process
is the HCP client: it makes its own identity for the visit, asks the person's VTA for read access through the
mediator, waits for approval on their phone (Keyring), then reads the approved parts. The site fills its form from
what it read.

The binary is the same program as the vta-agent-memory agent plugin, run through its `hcp` command with a separate
identity: no agent, no pairing, nothing left running after the visit. That is why the image installs the release
binary. A JavaScript or TypeScript HCP client could replace the binary later.

A visit, from the visitor's side: scan the code with Keyring. Your phone asks whether to tell the site which VTA to
ask; Yes gives the site your VTA's address and nothing else. Type the number the page shows on your phone and
approve. The form fills in. Revoke in Keyring and the page says access ended.

The form can be filled by a Claude model reading the notes the site may read: set `ANTHROPIC_API_KEY` (and optionally
`SCHOOL_FILL_MODEL`, default `claude-haiku-5-5`). The model is asked only for the school's fields, and a value is kept
only when the note it names is one the site read, word for word. Without a key, or on any error, a rule-based reader
fills the form, and nothing is sent to a model. [hcp-site/README.md](hcp-site/README.md)
has how the site reads the process's output.

## What you need

- A VTA at 0.95 or later that serves HCP (built with the `hcp` feature), which you hold.
- Keyring on your phone, linked to that VTA.
- Docker with Compose v2. The image downloads the prebuilt `vta-agent-memory` release binary (built with `hcp`)
  for your CPU (x86_64 or arm64 Linux) and checks it against the sha256 pinned in [plugin.pin](plugin.pin) (the one
  place the release is named): no Rust toolchain needed. The image is built on `node:24.23.0-slim`.

## Run it

```sh
cd examples/hcp-schools
cp .env.example .env
docker compose up --build
```

Then open http://localhost:8788/ and http://localhost:8789/. Both listen on 127.0.0.1 only, and each site serves one
visitor at a time (one visit, one CLI process). Requests must be addressed to localhost, 127.0.0.1 or [::1], so other
pages in your browser cannot start, reset or read a visit. Opening a site by another name (a LAN name or IP, for
example on a projector) gets "not allowed" until you list that host name, without a port, in `HCP_SITE_ALLOWED_HOSTS`
(comma-separated, in `.env` for Docker). The port mapping above is also localhost only; change it too for that.

Stop with `docker compose down`. That stops each site's CLI (and anything it started) and removes the visit folders;
`docker compose down -v` also deletes the volumes, so nothing is left. Ctrl-C in `docker compose up` does the same
stop. A visit's folder is also removed when the visit ends, and any left by a crash are removed at the next start (only folders the site made, marked as such). A second Ctrl-C exits at once.

Settings are in [.env.example](.env.example): `PLUGIN_VERSION` (optional: build another release than the one in
plugin.pin; its sum is then read from that release's SHA256SUMS),
`HCP_SITE_MEDIATOR_DID` (the mediator for the one-scan code; by default a public one), `SCHOOL_EXPIRES`, and
`SCHOOL_TRACE` (the sidebar above), `ANTHROPIC_API_KEY` and `SCHOOL_FILL_MODEL` for the model fill (export the key in your shell before
`docker compose up`; compose passes it through). Each
school's name, colours, fields and purpose are in [docker-compose.yml](docker-compose.yml).

Without Docker: Node 20+ and `vta-agent-memory` built with `hcp` on your PATH (or `HCP_SITE_PLUGIN=<its path>`),
then `./schools-start.sh`. It keeps its visits and logs in `visits/`. For the model fill, run `npm install` here once
and export `ANTHROPIC_API_KEY` before `./schools-start.sh`. Stop it with `./schools-stop.sh`.

## Show what is happening (optional, off by default)

For an audience that is not technical, each site can show a **What is happening** sidebar: a running log of the
visit, one line per step as it happens, newest highlighted, with the time. Each line names who is talking to whom
(Website, Keyring on your phone, your vault) in plain words. It is sized for a projected screen (640 px wide). The
technical line under each step is shown by default, with a blue label: **Trust Task:** for a real trust task type,
**Command:** for the plugin's command, and "Code flow" or "Keyring message" for the two names that are not trust tasks.
Steps with no confirmed name have no technical line. **Hide technical names** turns the lines off. Steps between the phone and the vault, which the site cannot see, appear
only once the next thing the site sees implies them, marked "reported by your phone". The sidebar collapses to a thin
rail with progress dots, remembers that and the technical toggle in the browser, and sits under the page on a phone.

It is off unless the site runs with `SCHOOL_TRACE=1`:

- Docker: `SCHOOL_TRACE=1 docker compose up` (or `SCHOOL_TRACE=1` in `.env`); it applies to both schools.
- Without Docker: `SCHOOL_TRACE=1 ./schools-start.sh`.

Off, the site records nothing, `/trace.json` is not found, and the pages are as before. On, the log is kept in memory
for the current visitor only (at most 100 lines, cleared by a new **Fill with Keyring** or **Start a new application**)
and served at `/trace.json` under the same localhost rules as the page. It holds field names and counts, never a
profile value, the notes' text, a DID, a link or the match number's digits.

## Keep the visit folders private

Each visit gets its own home folder (a Docker volume per school, or `visits/` without Docker). It holds that visit's
own keys, in plain files (`VTI_SECURE_STORE=file`, because a container has no keychain). Never share or commit it;
`visits/` is git-ignored. Like the rest of this kit, it is for demos only.

## A returning school keeps its key

Each school also keeps its HCP identity key between visits (`HCP_SITE_IDENTITY`: a volume per school, or
`visits/identity-*` without Docker), so a person's phone can recognise a school that comes back instead of treating it as
a stranger each time. What is kept depends on the plugin release the image uses:

- **Typed address:** the key is kept, one per VTA, with the plugin as pinned today.
- **One scan:** the key is kept once the plugin has `hcp connect --identity-store <dir>` (a vta-agent-memory release after
  `plugin.pin`'s). Until then each one-scan visit uses a new key, and the site says so in its log at start-up.
- The one-scan fetch (`--await-fetch`) is not used here and always makes a new one-time address.

The folder holds secret keys: private to the site, never in an image or in version control. `docker compose down -v`
deletes it and the school is a stranger again.

## Tests

```sh
node --test examples/hcp-schools/hcp-site/*.test.mjs
```

`npm test` at the repo root runs them too.

They cover the site, stopping it (no leftover CLI process or visit folder after SIGTERM or SIGINT) and plugin.pin's
sha256 check. They use a fake CLI ([hcp-site/testing/fake-cli.mjs](hcp-site/testing/fake-cli.mjs)) in a temporary folder and a
fake model, with no network, no key and no packages beyond Node's own.

An optional browser check of the "What is happening" sidebar (size, wrapping, collapse, the technical-names toggle and
that both survive a reload, at 1920, 1280 and 700 px) runs the real `server.mjs` with the fake CLI in Chromium. It is not
part of `npm test` or CI, and it skips itself when `playwright-core` or a browser is missing:
```sh
cd examples/hcp-schools
npm install --no-save playwright-core && npx playwright-core install chromium   # once
npm run test:browser
BROWSER_PATH=/usr/bin/google-chrome npm run test:browser                           # use an installed Chrome instead
```
