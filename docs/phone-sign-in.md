# Sign in from a real phone (Tessero Keyring)

Back to the [docs index](README.md). Do the local, no-phone version first ([two-use-cases.md](two-use-cases.md), or
`npm run start:oidc`): it needs no tunnels and shows the same sign-in with a scripted wallet.

> **Lab only, and public.** This opens public addresses to a VTA, a DID host, an OIDC provider and a demo page on your
> machine, with keys in plaintext. Use made-up data, and stop it when you are done. **A setup that stays up should use a real
> domain** with its own TLS and DNS, and real key storage ([SECURITY.md](SECURITY.md)), not quick tunnels.

## What you need

- Docker with Compose v2, Node 20+, npm 10+, `cloudflared`, about 20 GB free disk.
- A phone with a Tessero Keyring build that has **add a new sign-in app** (tessero-keyring PR 101 or later).
- A second screen (the computer) to show the sign-in code.

## Start

```sh
npm ci
npm run start:oidc-phone
```

> **Starting a phone lab can take 20 minutes or more.** It uses free Cloudflare quick tunnels, and since December 2026
> Cloudflare has often been slow to publish their names. Start it well before you need it, and leave it running while it
> says it is waiting: restarting begins the wait again, and after a few restarts Cloudflare refuses new tunnels for up to
> an hour. More in [troubleshooting](MODES.md#troubleshooting).

Images are pulled when published and built here when not (the DID host image is published: `npm run images:pull did-host`
fetches it ahead of time). The command then:

1. runs the stack in tunnel mode (VTA and mediator, no VTC);
2. opens three more quick tunnels: the DID host, the OIDC provider and the demo page;
3. starts the DID host (`did-hosting-daemon`, self-managed) and registers it at the VTA. Keyring makes a separate identity
   for each app it signs in to, and the VTA needs a host to publish that identity's DID on;
4. starts the OIDC provider with its public address, its DID published on the same host, and an **empty allow list**;
5. starts the demo school page, prints its address, and your VTA's address as text and as a QR code.

## On the phone

1. **Link your agent**: in Keyring, **Settings**, **My VTA**, **No code? Use your agent's address**. Paste the VTA address and
   press **Continue**. (The printed QR holds the same text: the phone's camera app can read it so you can copy it.)
2. Keyring shows **Your owner code**. **Share** or **Copy** it (Keyring asks for the phone's lock) and get it to the computer. There run:

   ```sh
   npm run agent-connect:link -- <code>
   ```

   Leave Keyring open. It says it is waiting for your agent host, and continues by itself a few seconds after the grant. The
   command waits for that (up to 3 minutes), then names the phone ([what it does](#what-linking-does)).
3. Open the demo page on the computer and press **Sign in with your VTA**. Scan the code **inside Keyring** (its **QR Code** tab), not
   with the phone's camera app: the camera app opens a web page, not Keyring. **The code lasts 2 minutes**; if Keyring or
   the page says it expired, start the sign-in again for a new one.
4. In Keyring press **Check it**, look at the address under **Sign in to a new app?**, and press **Continue**. Type the two-digit number
   the page now shows. You get one try.
5. The first try is refused, because nobody is on the allow list. Keyring shows the identifier it made for this app (a
   `did:webvh:...`), with **Copy identifier**. Let it in, then start the sign-in again:

   ```sh
   npm run oidc:allow -- did:webvh:...      # npm run oidc:allow -- list   shows who is allowed
   ```

   This time Keyring ends with **Sign in this browser?**: press **Approve**, then **Continue** on the page.

The page then shows the ID token's claims. The app sees a pairwise `sub`, not your DID.

## Stop

```sh
npm run stop:oidc-phone
```

It stops the tunnels, the demo page and the containers, and deletes their volumes and keys. Nothing can be resumed: the next
start has new addresses and new DIDs, so **remove the agent and the app's identity in Keyring** and link again.

## What linking does

`agent-connect:link` makes the phone an administrator of the lab VTA, and then the person's **HCP Management Client**: the one key
the VTA puts HCP requests to (a school asking to read your notes). With one administrator the VTA uses that one. A linked phone
is a second, and the VTA does not choose between two, so until one is named every HCP request fails. The name must be the
phone's long-term `did:peer`, which Keyring swaps in for its code when linking finishes; that is why the command waits. It also
sets where your notes are kept on the VTA.

- You left Keyring's waiting screen: **My VTA**, **Continue linking**, then **I've been added**.
- Interrupted, or linked with an older copy of this repository: `npm run agent-connect:link -- name`.
- Two phones: the first one named keeps the role. A second is linked, but HCP requests go to the first.
- `npm run agent-connect:link -- list` shows the administrators.

## Signing in again

The provider remembers the sign-in in that browser. **Log out** on the demo page ends only the demo page's session, so the next
**Sign in with your VTA** shows **Continue to ...** and **Not me** instead of a code: **Continue** signs in without the phone, **Not me**
asks for the phone again. A private window also starts afresh.

## Limits

- Quick tunnels: no uptime promise, new names every start, and Cloudflare may refuse new ones for up to an hour after many starts.
  A new name can take 20 minutes to be published: leave the start running ([MODES.md](MODES.md#troubleshooting)).
- Anyone who learns the demo page's or provider's address can open it while it runs. Only DIDs on the allow list can sign in.
  The stand-in wallet used by the local demo is **not** allowed here: its key comes from a fixed seed in this repository.
- The DID host's admin is your VTA. Its secrets are plaintext on its volume.
- The provider's state is in memory: if its container restarts, run `npm run stop:oidc-phone` and start again.
- Running beside another copy of the stack: set `COMPOSE_PROJECT_NAME`, `VTA_PORT`, `VTC_PORT`, `MEDIATOR_PORT`,
  `OIDC_PORT`, `DID_HOST_PORT` and `OIDC_SITE_PORT` to free values, and keep them set for the stop.
