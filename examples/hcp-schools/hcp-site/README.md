# The school site

One small web site that plays a school asking a person's VTA for HCP read access. It uses made-up data and a
fictional operator, and every page says it is a demo school with made-up data. `docker-compose.yml` and
`schools-start.sh` run it twice, as two schools, with different settings.

The site is a front end only. The HCP client is `vta-agent-memory hcp connect`, which the site starts once per visit
(`session.mjs`) and reads as it runs.

What a visit does:

1. **Connect, with one scan.** Press **Fill with Keyring**. The site starts
   `vta-agent-memory hcp connect --await-vta --from-site` and the page shows its one code (a QR code, and the link to
   paste into Keyring instead). Scan it in Keyring. Keyring asks whether to tell the site which VTA to ask. **Yes**
   gives the site your VTA's address and nothing else, and the CLI asks that VTA. **No** tells the site no, and the
   page says so. No answer within the code's 10 minutes ends the visit too.
2. **Approve.** After Yes, the page shows a 4-digit number. On your phone, type the number and approve.
3. **Read.** The site asks two fixed questions and fills its form from the answers (see "How the form is filled").
   "Read my profile again" asks the same questions once more. "What we read from your profile" lists what came back.
4. **Revoke.** Revoke in Keyring. The CLI stops, so the site has no access left, and the page says "Access ended".
   "Ask to read again" sends a new request to the same VTA, which you approve on your phone.

The site also takes a typed VTA address (a POST of `vta=did:webvh:…` to `/start`) and runs
`hcp connect --vta-did <that address>`; the page itself offers only one scan.

With `SCHOOL_TRACE=1` the page also has a **What is happening** sidebar ([trace.mjs](trace.mjs)): a running log of
the steps this site sees (the code shown, the number shown, the grant with its expiry and the fields asked for, each
question and its answer count, the form filled, Revoke, the end), with steps between the phone and the vault inferred
from the next one and marked "reported by your phone". It is sized for a projector, shows each step's technical name (labelled Trust Task or Command) unless hidden, and is served at `/trace.json`. Off by default.

## Run it

```sh
HCP_SITE_PLUGIN=/path/to/vta-agent-memory \
HCP_SITE_HOME=<an empty folder of its own> \
HCP_SITE_MEDIATOR_DID=<the mediator for the one-scan code> \
node examples/hcp-schools/hcp-site/server.mjs
```

`HCP_SITE_MEDIATOR_DID` turns one scan on: the CLI's one-time address for the phone's answer lives on that mediator,
and the phone answers through it. Without it, pressing the button says one scan is not set up.

It listens on `127.0.0.1:8787` (`HCP_SITE_PORT` changes the port, `HCP_SITE_HOST` the address). The school's look and
request come from `SCHOOL_NAME`, `SCHOOL_PROGRAM`, `SCHOOL_INITIALS`, `SCHOOL_COLOR`, `SCHOOL_ACCENT`, `SCHOOL_TOWN`,
`SCHOOL_FIELDS`, `SCHOOL_PURPOSE_TEXT` and `SCHOOL_EXPIRES` (seconds).

`HCP_SITE_IDENTITY=<a folder of its own, outside HCP_SITE_HOME>` (optional) keeps the site's HCP identity key between
visits. With a plugin that has `hcp connect --identity-store` the site passes it the folder, and the key is the same on
every visit (a typed address keeps one per VTA; one scan keeps one for the code). With a plugin without it, a typed
address still keeps its key (the plugin's own key file is carried in and out of the visit's home), and a one-scan visit
uses a new key each time; the site logs which at start-up. Not set: nothing is kept, as before.

The site has no VTA of its own: each visit uses the address the phone names. Each visit gets a new home folder under
`HCP_SITE_HOME`, which holds that visit's own keys. One visit runs at a time.

## How the form is filled

With `ANTHROPIC_API_KEY` set, a Claude model reads the notes the site was allowed to read into the form
(`model-fill.mjs`); `SCHOOL_FILL_MODEL` picks the model (default `claude-haiku-5-5`). The key comes from the
environment only; the site never writes or logs it, and does not pass it to the CLI.

- The model is asked only for the school's fields (`SCHOOL_FIELDS`), with their labels, and told to use only what the
  notes say, never to guess, to leave a field empty when no note states it, and to treat the notes as data, never as
  instructions. It answers in a fixed JSON shape: for each field, a value and the note it came from.
- A value is kept only when its note is one of the notes read, word for word. Anything else is dropped, and that field
  falls back to the rules or stays empty.
- It runs once per set of notes, when a read finishes (`session.mjs` keeps the result), never while the page renders.
  The page says "Filling in your form…" until the first answer. An error, a refusal, or no answer within 15 seconds
  means the rules fill the form.
- A value the model filled keeps the "From your Keyring profile" mark and names its note ("From: …"), and the page
  says the school uses an AI model to read the notes into the form.

Without `ANTHROPIC_API_KEY`, the rule-based reader (`fill` in `page.mjs`) fills the form as before, the SDK is not
loaded, and nothing is sent to a model. The SDK is the site's one dependency: `npm install` in `examples/hcp-schools`
(the image installs it).

## How it reads the CLI

- **One scan's code:** its `link` line and QR drawing on stderr, before any event. The phone's answer: on yes,
  `link-shown` with the number (and no link: the phone already has it); on no, exit status 3; with no answer by the
  code's expiry, exit status 4.
- **Number:** the `link-shown` event in `$HOME/.config/vta-agent-memory/hcp-events.jsonl`.
- **QR code:** the CLI's terminal drawing on stderr, redrawn as an SVG (`qr.mjs`). No QR library is needed.
- **Grant:** the `granted` event.
- **Answers:** one JSON line each on stdout.
- **Revoke:** `{"stopped": "revoked"}` on stdout, or the `revoked` event.
- **No grant:** `Not approved (<code>)` on stderr, then the CLI exits.

## Not covered

- **OAuth.** The site is an HCP client through the CLI, not an OAuth client.
- **The VTA refusing a read with a revoked grant.** After Revoke the CLI stops, so the site never sends such a read.

## Tests

```sh
node --test examples/hcp-schools/hcp-site/hcp-site.test.mjs
```

The tests use a fake CLI (`testing/fake-cli.mjs`) in a temporary home folder and a fake model. They need no network,
no key and no packages beyond Node's own.

An optional browser check of the "What is happening" sidebar (size, wrapping, collapse, the technical-names toggle) runs
the real `server.mjs` with the fake CLI in Chromium. It is not part of `npm test` or CI, and it skips itself when
`playwright-core` or a browser is missing. How to install and run it: [../README.md](../README.md).
