# The school site

One small web site that plays a school asking a person's VTA for HCP read access. It uses made-up data and a
fictional operator, and every page says it is a demo school with made-up data. `schools-start.sh` runs it twice, as two
schools, with different settings.

The site is the HCP client. It calls the developer kit's TypeScript library (`@vta-developer-kit/hcp`) in its own
process (`native-session.mjs`, with `../lib/nativeHost.mjs` for the identity, the sealed store and the mediator link).
There is no helper program and no child process. The kit is a local path dependency for now (`../package.json`); see
the assumptions document in `docs/` for why and for the published-package fallback.

What a visit does:

1. **Connect.** The visitor types their VTA's address and presses **Fill with Keyring**. The site asks that VTA for read
   access under the school's purpose and categories. Keyring shows the request in its Requests list; approve it there.
   (One scan, a code the phone reads, is built into the session but off here: it needs an inbox on a mediator that the
   kit does not provide yet.)
2. **Arrived.** The site has read what the grant allows and **shows it as it is**: the page says "Is this yours? Check
   what arrived" and "We have not used it". Nothing is filled in, no model is called, and the kit refuses writes. The
   visitor presses **Confirm** (the kit's confirm gate) or **No, give the access back**, which relinquishes the grant and
   keeps nothing.
3. **Read.** After Confirm the site reads again (now not display-only) and fills its form (see "How the form is filled").
   "Read my profile again" reads once more; "What we read from your profile" lists what came back.
4. **Revoke.** Revoke in Keyring. The site notices at its next check of the grant (a few seconds) or on the VTA's
   notice, and the page says "Access ended". "Ask to read again" sends a new request to the same VTA.
5. **Restart.** Stop and start the site: it takes the grant back from its sealed store and goes on from where the
   visitor was (confirmed, or still waiting to confirm), with no new request. A revocation made while it was down shows
   as "Access ended" at the first check.

With `SCHOOL_TRACE=1` the page also has a **What is happening** sidebar ([trace.mjs](trace.mjs)): a running log of
the steps this site sees. Off by default.

## Run it

```sh
npm install                      # once, in examples/hcp-schools
HCP_SITE_IDENTITY=<a folder of its own> node examples/hcp-schools/hcp-site/server.mjs
```

It listens on `127.0.0.1:8787` (`HCP_SITE_PORT` changes the port, `HCP_SITE_HOST` the address). The school's look and
request come from `SCHOOL_NAME`, `SCHOOL_PROGRAM`, `SCHOOL_INITIALS`, `SCHOOL_COLOR`, `SCHOOL_ACCENT`, `SCHOOL_TOWN`,
`SCHOOL_FIELDS`, `SCHOOL_PURPOSE_URI` and `SCHOOL_PURPOSE_TEXT` (the purpose and the
sentence the phone shows, unless the VTA has its own for that URI) and `SCHOOL_CATEGORIES` (default `general_preferences`, where Keyring files a
person's notes).
The old `SCHOOL_EXPIRES` is gone: the kit's request has no duration field, so the VTA and the person decide.

`HCP_SITE_IDENTITY` (required) is a folder private to the site (mode 0700) holding the site's key (`identity.seed`), the
key its records are sealed under (`seal.key`) and the sealed records (`sessions.json`: the grant and the VTA it came
from). Never share or commit it. Delete it and the school is a stranger again.

The site has no VTA of its own: each visit uses the address the visitor typed. One visit runs at a time.

## How the form is filled

With `ANTHROPIC_API_KEY` set, a Claude model reads the notes the site was allowed to read into the form
(`model-fill.mjs`); `SCHOOL_FILL_MODEL` picks the model (default `claude-haiku-5-5`). The key comes from the
environment only; the site never writes or logs it, and does not pass it anywhere else.

- The model is asked only for the school's fields (`SCHOOL_FIELDS`), with their labels, and told to use only what the
  notes say, never to guess, to leave a field empty when no note states it, and to treat the notes as data, never as
  instructions. It answers in a fixed JSON shape: for each field, a value and the note it came from.
- A value is kept only when its note is one of the notes read, word for word. Anything else is dropped, and that field
  falls back to the rules or stays empty.
- It runs once per set of notes, when a read finishes (`native-session.mjs` keeps the result, and only after the visitor confirms), never while the page renders.
  The page says "Filling in your form…" until the first answer. An error, a refusal, or no answer within 15 seconds
  means the rules fill the form.
- A value the model filled keeps the "From your Keyring profile" mark and names its note ("From: …"), and the page
  says the school uses an AI model to read the notes into the form.

Without `ANTHROPIC_API_KEY`, the rule-based reader (`fill` in `page.mjs`) fills the form as before, the SDK is not
loaded, and nothing is sent to a model. The SDK is the site's one dependency: `npm install` in `examples/hcp-schools`
(the image installs it).

## Not covered

- **OAuth.** The site is an HCP client, not an OAuth client.
- **The browser check of the sidebar.** It drove the old helper program; it was not ported (the page's layout is
  unchanged, but no browser run has been done since the change).
- **A real VTA, mediator or phone.** Nothing here has run against one; see `docs/hcp-step-5-run-book.md`.

## Tests

```sh
node --test examples/hcp-schools/hcp-site/*.test.mjs
```

`native.test.mjs` runs the site's visit on the kit's library against the kit's own fake VTA, with a simulated phone:
connect, the confirm gate, decline, a no, restart over the sealed store, revoke (and revoke while down), expiry, one
scan, no token in any output, and the model reading only after the confirm. `shutdown.test.mjs` starts the real
`server.mjs`. Both skip, rather than fail, when the kit is not installed. The rest cover the page, the form fill, the
trace log and the request handling. No test needs a network or a key. None of them replaces the real-phone run.
