# Demo schools: HCP consent

Two made-up schools, each a small web site, that show **HCP (Human Context Protocol)** consent: a site asks your
VTA, through your phone (Keyring), to read part of your profile, and fills its form from what you approve.

| Site | URL | Asks to read |
|---|---|---|
| Lincoln High School, transfer enrollment | http://localhost:8788/ | name, grade, courses |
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
  for your CPU (x86_64 or arm64 Linux) and checks it against the release's SHA256SUMS: no Rust toolchain needed.

## Run it

```sh
cd examples/hcp-schools
cp .env.example .env
docker compose up --build
```

Then open http://localhost:8788/ and http://localhost:8789/. Both listen on 127.0.0.1 only. Stop with
`docker compose down`; `docker compose down -v` also deletes the visits.

Settings are in [.env.example](.env.example): `PLUGIN_VERSION` (the release tag the image downloads, a build arg),
`HCP_SITE_MEDIATOR_DID` (the mediator for the one-scan code; by default a public one), `SCHOOL_EXPIRES`, and
`ANTHROPIC_API_KEY` and `SCHOOL_FILL_MODEL` for the model fill (export the key in your shell before
`docker compose up`; compose passes it through). Each
school's name, colours, fields and purpose are in [docker-compose.yml](docker-compose.yml).

Without Docker: Node 20+ and `vta-agent-memory` built with `hcp` on your PATH (or `HCP_SITE_PLUGIN=<its path>`),
then `./schools-start.sh`. It keeps its visits and logs in `visits/`. For the model fill, run `npm install` here once
and export `ANTHROPIC_API_KEY` before `./schools-start.sh`.

## Keep the visit folders private

Each visit gets its own home folder (a Docker volume per school, or `visits/` without Docker). It holds that visit's
own keys, in plain files (`VTI_SECURE_STORE=file`, because a container has no keychain). Never share or commit it;
`visits/` is git-ignored. Like the rest of this kit, it is for demos only.

## Tests

```sh
node --test examples/hcp-schools/hcp-site/hcp-site.test.mjs
```

They use a fake CLI ([hcp-site/testing/fake-cli.mjs](hcp-site/testing/fake-cli.mjs)) in a temporary folder and a
fake model, with no network, no key and no packages beyond Node's own.
