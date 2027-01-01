# Build with the developer kit (Python and TypeScript)

Back to the [docs index](README.md). For a developer who wants **wallet sign-in** (OpenID Connect) or a person's
**memory** (HCP, the Human Context Protocol) in their own application, with this repository as the local VTA to build
against. VTA Farm does not offer the OIDC provider yet, so run it here.

The libraries, the example programs and their reference documentation live in the
**[VTA developer kit](https://github.com/OpenVTC/vta-developer-kit)**. This page only runs them against this starter's
stack, with the settings filled in for you. For what each program does, its settings and its API, read the kit:

| You want | Python | TypeScript |
|---|---|---|
| "Sign in with your VTA" (OIDC) | [`examples/python-oidc`](https://github.com/OpenVTC/vta-developer-kit/blob/main/examples/python-oidc/README.md) | [`examples/typescript`](https://github.com/OpenVTC/vta-developer-kit/blob/main/examples/typescript/README.md) (`oidc.mjs`) |
| Read what a person shares (HCP) | [`examples/python-connect`](https://github.com/OpenVTC/vta-developer-kit/blob/main/examples/python-connect/README.md) | [`examples/typescript`](https://github.com/OpenVTC/vta-developer-kit/blob/main/examples/typescript/README.md) (`hcp.mjs`) |

Jump to: [Python](#python) or [TypeScript](#typescript). There is **no phone** anywhere on this page: your terminal plays
the wallet. **Nothing here is for real users** ([Current limitations](#current-limitations)).

Connecting an existing product instead of writing code? [third-party-apps.md](third-party-apps.md).

## Once: get ready

You need Linux, Docker with Compose, Node 22 or newer with **npm 10 or newer** (`node -v`; Ubuntu 24.04's own `nodejs` package is too old), `git` and `curl`, about 2 GB of free disk
for the images, and for sign-in a Chrome or Chromium (`BROWSER_BIN=<path>` if it is not found). You do **not** need Python or
Rust on your machine: the examples run in containers, and the kit's packages are downloaded from its
[release](https://github.com/OpenVTC/vta-developer-kit/releases/tag/kit-v0.1.0), ready built. No GitHub sign-in is needed.
Docker must work without `sudo` (`docker ps`).

```sh
git clone https://github.com/bmiller59/openvti-starter && cd openvti-starter
npm ci
```

The developer kit is cloned beside this folder (`../vta-developer-kit`, at the release tag `kit-v0.1.0`) the first time it
is needed, for the examples and their compose files. To use another checkout, set `KIT_DIR=<path>` in the shell for every
command; a checkout you already have is used as it is.

The first run of a command copies the kit's example to `kit-apps/<name>/` (ignored by git). **That copy is yours:** edit it
and run the same command again. Delete the folder to get the kit's version back.

## Python

### Python: sign in

```sh
npm run start:oidc            # the VTA and the OIDC provider (the first time also downloads their images)
npm run kit:oidc -- python    # the kit's Flask and Authlib site, in a throwaway browser
```

In the browser, press **Sign in with your VTA**. The provider's page shows a number. Type it in the terminal, then press
**Continue** in the browser. The number must be typed within the time the page gives.

**You should see:** `Example app`, `Signed in.`, `Your identifier in this app:` and a 43-character identifier (not your
DID). **Log out** returns to the sign-in link.

Try the refusal: `npm run kit:oidc -- python --as=bob` signs in as someone who is not on the provider's allow list. The
terminal prints `The provider refused at "prove" (auth/oob:notAuthorized)`, the browser shows `Sign-in did not complete.`, the
app's log shows `sign-in refused: … access_denied`, and the site never gets an identifier.

**Ctrl-C** ends the browser and removes the example's containers. The stack stays up for the next run;
`npm run stop:oidc` stops it.

### Python: read a person's memory

Two terminals. The first one is the phone:

```sh
npm run start:hcp             # a lab VTA and mediator; leave it running
```

Wait for `This terminal is the phone`. In a second terminal, in the same folder:

```sh
npm run kit:hcp -- python             # downloads the kit's wheel the first time, then asks for access
```

It prints a four-digit number and waits. In the first terminal type `y` and Enter (the stand-in does not ask for the
number; a real wallet may). Then:

```sh
npm run kit:hcp -- python confirm     # the person says what arrived is theirs
npm run kit:hcp -- python show        # read again, under the connection the service kept
```

**You should see:** five made-up lines about "Sam Rivera" with `"displayOnly": true`; after `confirm`, `show` says
`"displayOnly": false`. Now type `r` in the first terminal (revoke), and `show` answers `not connected: revoked`.

Clean up: `npm run kit:hcp -- python down` (the two containers and what they kept), then `q` in the first terminal
(it removes them too), and `npm run stop:hcp`. The image stays: `docker image rm vta-kit-connect-example`.

### The Python wheel

The Python client needs the kit's **wheel** (the connect service and its client in one file). `npm run kit:hcp -- python`
downloads it from the kit's release for your CPU (Linux x86_64 or arm64), checks it against the release's `SHA256SUMS` and
keeps it in `../vta-developer-kit/examples/python-connect/dist/`. A wheel already there is used instead.

To use the wheel in your own project, outside this starter, follow the kit's
[install steps](https://github.com/OpenVTC/vta-developer-kit/blob/kit-v0.1.0/examples/python-connect/README.md#install). The
release files carry a build provenance attestation; with GitHub's `gh`, signed in:
`gh attestation verify <file> --repo OpenVTC/vta-developer-kit`.

**Only if the release does not suit you** (a change of your own to the kit), build the wheel. It needs Rust through
`rustup`, [uv](https://docs.astral.sh/uv/) and, on Debian or Ubuntu, `libdbus-1-dev pkg-config`; it compiles for many
minutes and takes several GB of disk and memory:

```sh
CARGO_BUILD_JOBS=2 ../vta-developer-kit/examples/python-connect/build-wheel.sh
```

It lands in the same `dist/` folder. Remove the downloaded wheel from there first, or pass yours as `WHEEL=<file.whl>`
if its version is higher.

## TypeScript

### TypeScript: sign in

```sh
npm run start:oidc                # the VTA and the OIDC provider (not needed if it is still up)
npm run kit:oidc -- typescript    # the kit's openid-client program, in a throwaway browser
```

Press **Sign in with your VTA**, type the number the page shows into the terminal, press **Continue**.

**You should see:** `Example app`, `Signed in.` and a 43-character identifier in this app. **Log out** returns to the
sign-in link. `npm run kit:oidc -- typescript --as=bob` shows the refusal. **Ctrl-C** ends it; `npm run stop:oidc` stops
the stack. It uses no kit package: any OpenID Connect library does this.

### TypeScript: read a person's memory

Terminal one, the phone:

```sh
npm run start:hcp                 # leave it running
```

Terminal two, once the first says `This terminal is the phone`:

```sh
npm run kit:hcp -- typescript     # installs the kit's released packages the first time, then asks for access
```

It prints a four-digit number; type `y` and Enter in terminal one.

**You should see:** five made-up lines about "Sam Rivera", `"displayOnly": true`, then `confirmed.`.

```sh
npm run kit:hcp -- typescript show     # reads again under the connection kept in kit-apps/hcp-typescript/hcp-state
```

`show` prints the lines with `"displayOnly": false`. Type `r` in terminal one and `show` answers
`the connection has ended: run  node hcp.mjs <vta-did>  again` (here that is `npm run kit:hcp -- typescript`). Then `q` in
terminal one and `npm run stop:hcp`.

The packages are not on npm: the command installs them from the kit's release by URL. To install them in your own
project, follow the kit's [install steps](https://github.com/OpenVTC/vta-developer-kit/blob/kit-v0.1.0/examples/typescript/README.md#install).
**Only for a change of your own to the kit:** `KIT_FROM_SOURCE=1 npm run kit:hcp -- typescript` builds and packs them from
the checkout (delete `kit-apps/hcp-typescript/node_modules` first if the released ones are installed).

## Common errors

| You see | Do this |
|---|---|
| `this developer kit checkout does not have that example yet` (or `… does not have it yet`) | Your kit checkout is older than the release, or a clone of a fork. Move `../vta-developer-kit` aside so it is cloned again, or set `KIT_DIR` to a checkout that has it. |
| `the OIDC provider is not up` / `does not answer` | `npm run start:oidc`. After a reboot the provider's state is gone: the same command again. |
| `the HCP lab is not running` | `npm run start:hcp` in another terminal and leave it open. |
| `cannot reach the lab's VTA over TLS: unable to get local issuer certificate` | Your `node` ignores `NODE_EXTRA_CA_CERTS` (a binary with file capabilities does). Run with another Node first on `PATH`. |
| `port 18443 is in use` (or `8788`, `8789`) | The two stacks do not run together: `npm run stop:oidc` before `start:hcp`, and `q` or `npm run stop:hcp` before `start:oidc`. |
| `port 18100 is in use` | Something else has it: `VTA_PORT=18101 npm run start:hcp`. |
| `port is already allocated` from the sign-in app | `KIT_APP_PORT=8012 npm run kit:oidc -- …`. |
| `could not listen on 127.0.0.1:19443` | Another `kit:oidc` or `demo:browser` is running, or set `OIDC_BROWSER_PORT`. |
| `No Chromium-family browser found` | Set `BROWSER_BIN`, or run the printed command in one. |
| `no wheel for this machine` | [The Python wheel](#the-python-wheel). |
| A request that waits and then ends without your answer | Terminal one must still be running; answer its `approve? [y/n]` there. |
| `npm` fails with a 404 for `@vta-developer-kit/interface` | npm 9. Use npm 10 or newer. |
| `Docker Compose is configured to build using Bake, but buildx isn't installed` | Nothing: the build still works. |
| Anything about an image | `npm run doctor`, then `npm run images:pull` (`vta`, `mediator`, `oidc-provider`). |

## Cleaning up

`Ctrl-C` in `kit:oidc` and `npm run kit:hcp -- python down` remove what the examples started. `npm run stop:oidc` and
`npm run stop:hcp` stop the stacks; `npm run reset` also deletes the starter's VTA data and keys. Your copies in
`kit-apps/` (with the example's keys and connections) stay until you delete them.

## Current limitations

- **Pre-release, and only on GitHub.** The packages are on neither PyPI nor npm; they come from the kit's release
  `kit-v0.1.0`.
- **Wheels are Linux only** (x86_64 and arm64). These steps were run on Linux; macOS is not tested.
- **Python reaches HCP through the connect service**, a small program beside your application. A full native Python Trust
  Tasks library is planned ([dtgwg-trust-tasks-tf#1735](https://github.com/trustoverip/dtgwg-trust-tasks-tf/issues/1735);
  TypeScript parity: [#1736](https://github.com/trustoverip/dtgwg-trust-tasks-tf/issues/1736)).
- **Not for real users without hosting.** The stack is a playground: plaintext keys, a made-up issuer name with a
  throwaway certificate, a stand-in instead of a phone ([SECURITY.md](SECURITY.md)). Real use needs a VTA, mediator and
  OIDC provider hosted on a real domain, and a real wallet; VTA Farm does not offer the OIDC provider yet.
- **The OIDC provider never signs RS256 and has no end-session endpoint.** The kit's READMEs say what that means.
- The kit is pre-release; its limits: [KNOWN-LIMITS.md](https://github.com/OpenVTC/vta-developer-kit/blob/main/docs/KNOWN-LIMITS.md).
