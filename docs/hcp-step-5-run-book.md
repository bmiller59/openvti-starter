# Run-book: the school sites on the native library, with a real phone

With no phone, use `npm run demo:hcp` instead ([two-use-cases.md](two-use-cases.md), section 3b).

Back to the [docs index](README.md). This is the acceptance run for step 5 of the native HCP plan.

**Step 5 is NOT done on the plan's terms until this run has been made and its results recorded below.** The plan says:
"Done when both pass connect, confirm, restart and revoke against a local VTA and mediator with a real phone, with no
module." The headless tests (`node --test examples/hcp-schools/hcp-site/*.test.mjs`) run the same four steps against the
developer kit's fake VTA and a simulated phone. They are evidence that the site's code is right, not that a real VTA,
mediator or phone agrees. Nothing in this repository has been run against a real phone.

"No module" means: no connect service, no OIDC bridge, no helper program. The site is the only HCP client, in process.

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

1. Start the lab: `npm ci && npm run images:pull && npm run up -- --tunnel`. It must end with the probe passing.
2. Link the phone to the lab VTA as its owner, as in steps 2 and 3 of [agent-connect](../examples/agent-connect/README.md#steps)
   (add the VTA in Keyring, give its code to the lab with `npm run agent-connect:link -- <code>`). Skip the plugin steps:
   this run does not use the plugin or Claude Code. Write down the VTA's address (`VTA_DID` in `.env`): you type it into the sites.
3. Put the library in the sites: `cd examples/hcp-schools && npm install`. Check that `node_modules/@vta-developer-kit/hcp` is a link
   to the kit and that it loads: `node -e "import('@vta-developer-kit/hcp').then(m => console.log(typeof m.HcpKitClient))"` prints `function`.
4. Put made-up data in the profile, in Keyring's "Your profile". For Round Rock: a name, a grade, completed courses with
   grades. For Riverside: a name, a grade, activities, awards. Note, for each, the **category** the entry is filed under.
   The sites ask for `SCHOOL_CATEGORIES` (default `profile`); if the arrived list in the run is empty or short, the category
   name differs: set `SCHOOL_CATEGORIES=<the names, comma-separated>` and start again. Record what you used.
5. Start the sites: `./schools-start.sh` (add `SCHOOL_TRACE=1` to see the "What is happening" log, which helps when
   something stops). Both must answer: it prints each site's title. Logs: `visits/roundrock.log`, `visits/riverside.log`.
6. Confirm there is no module: in the kit, `ls modules/` shows nothing but a placeholder (or is absent); no connect-service
   or bridge process runs (`ps aux | grep -i -E "connect-service|oidc"` finds nothing); and each site has no child process
   (`pstree -p $(cat visits/roundrock.pid)` shows the node process alone).

## The run, for each site (do Round Rock, then Riverside)

Open the site (http://localhost:8788/ or :8789/) on the computer. Tick each line only when you saw it.

**A. Connect**
1. Type the VTA's address, press **Fill with Keyring**. The page says it is waiting for your approval.
2. On the phone, open Requests. Seen with VTA 0.111.0 (stand-in phone) on a lab made by the current `vta-entrypoint.sh`:
   "Agent …xxxxxxxx (did:key:…), operated by OpenVTI starter lab (demo), asks to use your context. The agent says it asks on
   behalf of Round Rock High School (stated by the agent, not verified).", "read: profile.", "For: Transfer enrollment: your name,
   grade and courses." It must ask for no other category and no write. Record what Keyring shows. Approve it. A VTA set up
   before this wording keeps its config (first boot only): it names no operator.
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
- **Arrived list empty:** the category (setup 4).
- **Restart asks again:** `visits/identity-*` must be the same folder across the stop and start, and the grant must not have ended.
- **No answer from DIDComm:** the library reaches the VTA over DIDComm through its mediator here; the TSP leg over a mediator is not provided by the kit yet.
