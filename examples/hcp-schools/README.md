# Demo schools: HCP consent

Two made-up schools, each a small web site, that show **HCP (Human Context Protocol)** consent: a site asks your
VTA, through your phone (Keyring), to read part of your profile, and fills its form from what you approve.

| Site | URL | Asks to read |
|---|---|---|
| Round Rock High School, transfer enrollment | http://localhost:8788/ | name, grade, courses |
| Riverside STEM Academy, Summer Robotics Program | http://localhost:8789/ | name, grade, activities, awards |

Each one says on its page why it asks ("Transfer enrollment: your name, grade and courses", "Summer
program application: your name, grade, activities and awards"). The schools, the people and the data are made up.

## How the sites work

Each site is the HCP client for its visitors. It calls the developer kit's TypeScript library
(`@vta-developer-kit/hcp`) in its own process: no helper program, no child process. When a visitor types their VTA's
address and presses **Fill with Keyring**, the site asks that VTA for read access through its mediator, waits for the
approval on their phone (Keyring), then reads the approved parts. [hcp-site/native-session.mjs](hcp-site/native-session.mjs)
is the visit; [lib/nativeHost.mjs](lib/nativeHost.mjs) gives the library its key, its sealed store and its mediator link.

A visit, from the visitor's side: type your VTA's address; Keyring shows the request in its Requests list; approve it.
The site then **shows what arrived and waits**: it has not used it, filled nothing, and cannot write. Press **Confirm**
(or give the access back). The form fills in. Revoke in Keyring and the page says access ended. Restart the site and it
takes the grant back from its sealed store, without a new request.

One scan (a code the phone reads) is built into the session and tested against the kit's fake, but off in the sites:
it needs an inbox on a mediator, which the kit does not provide yet.

**Status.** The headless tests pass against the kit's fake VTA. With the Keyring app in an Android emulator, connect, confirm, restart and
revoke passed for Round Rock, and connect and giving the access back for Riverside (2026-12-28). The plan's step 5 is **not done** until the full
run-book has passed on a physical phone: [../../docs/hcp-step-5-run-book.md](../../docs/hcp-step-5-run-book.md).

The form can be filled by a Claude model reading the notes the site may read: set `ANTHROPIC_API_KEY` (and optionally
`SCHOOL_FILL_MODEL`, default `claude-haiku-5-5`). The model is asked only for the school's fields, and a value is kept
only when the note it names is one the site read, word for word; it is called only after the visitor confirms. Without a
key, or on any error, a rule-based reader fills the form, and nothing is sent to a model.
[hcp-site/README.md](hcp-site/README.md) has the detail.

## What you need

- A VTA that serves HCP (built with the `hcp` feature), which you hold, with entries filed under the categories the
  school asks for (`SCHOOL_CATEGORIES`, default `general_preferences`, where Keyring files your notes).
- Keyring on your phone, linked to that VTA.
- Node 22+ with npm 10+ (npm 9 fails with a 404 for `@vta-developer-kit/interface`) and the kit checked out beside this repository: `package.json` names it as a local path dependency (`file:` to the
  kit's `packages/hcp`, which must be built). Today: `git clone https://github.com/bmiller59/vta-developer-kit` next to this
  repository, then install and build it ([two-use-cases](../../docs/two-use-cases.md), section 3a).
- The VTA's DID and mediator must meet the links specification's host rules (a public DNS name of two or more labels,
  https/wss). For a local lab on private names over https, set `HCP_SITE_ALLOW_PRIVATE=1`. `HCP_SITE_ALLOW_INSECURE=1` also allows plain http,
  and then resolves DIDs over http, so it does not work against an https-only stack.

## Try it with no phone

From the repository root: `npm run demo:hcp` brings up a real VTA and mediator and plays the phone in your terminal
([two-use-cases](../../docs/two-use-cases.md), section 3b).

## Run it

```sh
cd examples/hcp-schools
npm install
./schools-start.sh
```

Then open http://localhost:8788/ and http://localhost:8789/. Both listen on 127.0.0.1 only, and each site serves one
visitor at a time. Requests must be addressed to localhost, 127.0.0.1 or [::1], so other pages in your browser cannot
start, reset or read a visit. Opening a site by another name (a LAN name or IP, for example on a projector) gets "not
allowed" until you list that host name, without a port, in `HCP_SITE_ALLOWED_HOSTS` (comma-separated).

Stop with `./schools-stop.sh`. The sites close their connections and exit; the kept grant stays in
`visits/identity-*` (sealed), so the next start takes it back. Delete those folders and nothing is left. The Docker
image and compose file are gone for now: the image installed the old helper binary, and the kit is not yet a package it
could install (assumption A5-4, in `docs/`).

Settings are in [.env.example](.env.example): `SCHOOL_CATEGORIES`, `HCP_SITE_ALLOW_PRIVATE`, `HCP_SITE_ALLOW_INSECURE`, `SCHOOL_TRACE`,
`ANTHROPIC_API_KEY` and `SCHOOL_FILL_MODEL`. Each school's name, colours, fields and reason are set in
[schools-start.sh](schools-start.sh).

## Show what is happening (optional, off by default)

For an audience that is not technical, each site can show a **What is happening** sidebar: a running log of the
visit, one line per step as it happens, newest highlighted, with the time. Each line names who is talking to whom
(Website, Keyring on your phone, your vault) in plain words. It is sized for a projected screen (640 px wide). The
technical line under each step is shown by default, with a blue label: **Trust Task:** for a real trust task type,
and "Code flow" or "Keyring message" for the two names that are not trust tasks.
Steps with no confirmed name have no technical line. **Hide technical names** turns the lines off. Steps between the phone and the vault, which the site cannot see, appear
only once the next thing the site sees implies them, marked "reported by your phone". The sidebar collapses to a thin
rail with progress dots, remembers that and the technical toggle in the browser, and sits under the page on a phone.

It is off unless the site runs with `SCHOOL_TRACE=1`:

- `SCHOOL_TRACE=1 ./schools-start.sh`; it applies to both schools.

Off, the site records nothing, `/trace.json` is not found, and the pages are as before. On, the log is kept in memory
for the current visitor only (at most 100 lines, cleared by a new **Fill with Keyring** or **Start a new application**)
and served at `/trace.json` under the same localhost rules as the page. It holds field names and counts, never a
profile value, the notes' text, a DID, a link or the match number's digits.

## Keep the identity folders private

Each school keeps one folder (`visits/identity-*`, `HCP_SITE_IDENTITY`, mode 0700) holding its HCP identity key
(`identity.seed`), the key its records are sealed under (`seal.key`) and the sealed records (`sessions.json`: the grant
and the VTA it came from). The same key on every start is what lets a person's phone recognise a school that comes back.
The seal stops a copied `sessions.json` from opening on its own; it does not stop a reader of the whole folder, because
a plain server has no keychain. Never share or commit the folder (`visits/` is git-ignored). Like the rest of this kit,
it is for demos only. Deleting it makes the school a stranger again and drops any kept grant.

## Tests

```sh
node --test examples/hcp-schools/hcp-site/*.test.mjs
```

`npm test` at the repo root runs them too. They cover the page and form fill, the trace log, the request handling, and
the visit on the kit's library against its fake VTA (connect, confirm, decline, restart over the sealed store, revoke),
and the real `server.mjs` stopping on SIGTERM and SIGINT. They use the kit's fake VTA, a fake model, no network and no
key; the kit-dependent files skip when the kit is not installed. They are not the real-phone run.
