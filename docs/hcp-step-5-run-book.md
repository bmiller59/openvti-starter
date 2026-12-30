# Run-book: the school sites on the native library, with a real phone

With no phone, use `npm run demo:hcp` instead ([two-use-cases.md](two-use-cases.md), section 3b).

Back to the [docs index](README.md). This is the acceptance run for step 5 of the native HCP plan.

**Step 5 is NOT done on the plan's terms until this run has been made and its results recorded below.** The plan says:
"Done when both pass connect, confirm, restart and revoke against a local VTA and mediator with a real phone, with no
module." The headless tests (`node --test examples/hcp-schools/hcp-site/*.test.mjs`) run the same four steps against the
developer kit's fake VTA and a simulated phone. They are evidence that the site's code is right, not that a real VTA,
mediator or phone agrees. Keyring itself has been run in an Android emulator, not on a physical phone.

"No module" means: no connect service, no OIDC bridge, no helper program. The site is the only HCP client, in process.

> **Starting a phone lab can take 20 minutes or more.** It uses free Cloudflare quick tunnels, and since December 2026
> Cloudflare has often been slow to publish their names. Start it well before you need it, and leave it running while it
> says it is waiting: restarting begins the wait again, and after a few restarts Cloudflare refuses new tunnels for up to
> an hour. More in [troubleshooting](MODES.md#troubleshooting).

## What you need

- A phone with a Keyring build that has the HCP request screens (Requests list, Your profile, revoke), on the account you
  will link to the lab VTA.
- The lab with a mediator, in tunnel mode (a phone cannot reach `localhost`, and the library refuses `localhost`, IP
  addresses and ports in a DID host): [MODES.md](MODES.md#tunnel-mode-in-short). The VTA must be the pinned one built with `hcp`
  ([PINS.md](PINS.md)). Docker, `cloudflared`, 20 GB or more of free disk. Use made-up data only: the tunnels are public.
- The developer kit checked out where `examples/hcp-schools/package.json` expects it, with its library built (the kit's
  README). Node 20+.
- Entries in the person's profile for the sites to read (step 4 below).

## Setup

1. Start the lab: `npm ci && npm run start:hcp-phone`. It must end with the probe passing. (A lab from `npm run start:oidc-phone`
   works too; then also run `npm run hcp:kit`.)
2. Link the phone to the lab VTA as its owner: steps 1 and 2 of [phone-sign-in.md](phone-sign-in.md#on-the-phone), where Keyring
   shows **Your owner code** and `npm run agent-connect:link -- <code>` takes it. Leave Keyring open; it continues by itself. The
   command must end with **this phone now answers HCP requests**. If it does not, run `npm run agent-connect:link -- name`: without it
   the VTA has two administrators and refuses every request ([why](phone-sign-in.md#what-linking-does)).
   Write down the VTA's address (`VTA_DID` in `.env`): you type it into the sites.
3. The start command put the library in the sites (by hand: `cd examples/hcp-schools && npm install`). Check that `node_modules/@vta-developer-kit/hcp` is a link
   to the kit and that it loads: `node -e "import('@vta-developer-kit/hcp').then(m => console.log(typeof m.HcpKitClient))"` prints `function`.
4. Put made-up data in the profile: in Keyring, **AI agents**, **Your profile**, **Add a note**. For Round Rock: a name, a grade,
   completed courses with grades. For Riverside: a name, a grade, activities, awards. Keyring files every note under the HCP category
   `general_preferences`, which is what the sites ask for. For notes another app filed elsewhere, start the sites with
   `SCHOOL_CATEGORIES=<the names, comma-separated>`; the VTA sends only notes in the categories that were asked for.
5. Start the sites: `./schools-start.sh` (add `SCHOOL_TRACE=1` to see the "What is happening" log, which helps when
   something stops). Both must answer: it prints each site's title. Logs: `visits/roundrock.log`, `visits/riverside.log`.
6. Confirm the site is the only HCP client: it has no child process (`pgrep -P "$(cat visits/roundrock.pid)"` prints nothing; the
   same for `riverside.pid`). After `start:oidc-phone` an OIDC provider container also runs: it is the sign-in demo's, and takes no part here.

## The run, for each site (do Round Rock, then Riverside)

Open the site (http://localhost:8788/ or :8789/) on the computer. Tick each line only when you saw it.

**A. Connect**
1. Type the VTA's address, press **Fill with Keyring**. The page says it is waiting for your approval and shows a **four-digit number**.
2. On the phone, open **AI agents**, **Requests**, and the waiting line (it expires after about 5 minutes). Keyring asks for the number first:
   type the one on the page. **You get one try**; a wrong number ends the request. Then it shows what is asked. Seen in an emulator (Keyring
   b5109d203, VTA 0.111.0): "Let “Unnamed reader” read your profile?", the school's sentence, "Reads: general preferences", "For: 4 hours". It must
   ask for no other category and no write. Record what Keyring shows, then press **Approve with fingerprint**.
   **Do not press Android's Back on this screen: it counts as Decline**, and the site has to ask again.
3. Within a few seconds the page changes to **Is this yours? Check what arrived**.

**B. Confirm (the gate)**
4. The page lists what arrived and says "We have not used it". The form below it is empty. Compare with the phone's
   profile: the list must be only what the grant covers.
5. With `ANTHROPIC_API_KEY` set, check the site's log shows no model call yet (the form is not filled before the confirm).
6. Press **Confirm**. The page changes to **Check your details** with the form filled and the grant's end time. In the
   phone's connection list the school shows as connected.
7. Try the other branch once on a fresh visit: reach "Is this yours?" again (Start a new application, approve again) and
   press **No, give the access back**. The page says you gave the access back, shows nothing from the profile, and the
   phone's list no longer shows the connection as active.

**C. Restart**
8. Reach **Check your details** again (confirmed). Stop the sites: `./schools-stop.sh`. Start them: `./schools-start.sh`.
9. Reload the page. It must show **Check your details** with the form filled and the same end time, and the phone must
   **not** show a new request. (If it asks again, the sealed store was not read: check `visits/identity-*/sessions.json`
   exists and the site's log.)
10. Repeat from a visit that has arrived but is **not** confirmed: stop and start, reload. The page must show
    "Is this yours?" again, unconfirmed, with no new request on the phone.
11. Revoke while down: with a confirmed visit, `./schools-stop.sh`, revoke the connection on the phone, then
    `./schools-start.sh` and reload. The page must say **Access ended** and show nothing from the profile.

**D. Revoke**
12. With a confirmed visit showing the form, revoke the connection in Keyring.
13. Within about ten seconds the page (it reloads on its own) says **Access ended**. "Read my profile again" is gone.
14. Press **Ask to read again**: a new request reaches the phone's Requests list. Deny it. The page says it was not approved.

**E. Edges worth a look (not part of the plan's four steps)**
15. A **wrong address** (a VTA that does not exist): the page says the VTA could not be reached or the request could not be sent, no stack trace.
16. **Let a request expire** on the phone: the page says it expired.
17. Open the page from another host name: "not allowed" (as before).

## Record the result

Write the result in the pull request (the plan: "results in the PR"), with: the date, the commit of this repository and of
the kit, the lab's pinned versions (`pins.json`), the phone's Keyring build, the categories used, and for each of the 17
lines pass, fail or not tried, with the page text or log line for any failure. Do not paste a DID, a link or a token.

| Site | A connect | B confirm | C restart | D revoke | Notes |
|---|---|---|---|---|---|
| Round Rock | not run | not run | not run | not run | |
| Riverside | not run | not run | not run | not run | |

Step 5 is done only when both rows read pass on A to D, and line 6 of the setup held.

## If it does not work

- **"Your VTA could not be reached"** at once: the library refuses a host that breaks VTI-LNK-060 (a name with a port,
  `localhost`, an IP, one label). In tunnel mode the names are public, so this means the address was typed wrong or the
  tunnel is down: `npm run tunnel:probe`. For a lab on private names, start the sites with `HCP_SITE_ALLOW_PRIVATE=1`
  (demo only; `ALLOW_INSECURE` would resolve DIDs over plain http). The host rules for the VTA DID still apply.
- **Waiting forever:** the request is held at the VTA until the phone decides. Check the phone's Requests list, then the VTA's log (`npm run vta:logs`).
- **"Your VTA could not be reached, or it refused the request"** and the VTA's log says `Ambiguous`, or **Your profile** does not load on the phone:
  the phone was not named (setup 2): `npm run agent-connect:link -- name`.
- **"You said no on your phone"** when you did not: Android's Back on the approve screen is a Decline. Ask again.
- **"Nothing was sent"** after an approval: no note is filed under a category the site asked for (setup 4).
- **Restart asks again:** `visits/identity-*` must be the same folder across the stop and start, and the grant must not have ended.
- **No answer from DIDComm:** the library reaches the VTA over DIDComm through its mediator here; the TSP leg over a mediator is not provided by the kit yet.
