# Images: pull the prebuilt ones, or build locally

Part of the [docs index](README.md). Pins and drift checks: [PINS.md](PINS.md).

> **Since 2026-12-24 (pins moved to vta 0.111.0 / vtc 0.58.0):** the VTA and VTC images for these pins are published (`images.yml` runs 51681620093 and 51692675492, digests in `pins.json` and [PINS_LOG.md](../PINS_LOG.md)), so `images.available` is `true` and `npm run images:pull` then `npm run up` is the default path. The OIDC provider image is published too (`images.yml` run 51706016989; the first run, 51697245711, failed on amd64 for lack of memory): `npm run images:pull oidc-provider` and `npm run images:verify oidc-provider`, once its GHCR package is made public (it starts private; see [two-use-cases.md](two-use-cases.md)). Until then, or to build it yourself, use `npm run images:build oidc-provider` (15 minutes or more). The mediator image is unchanged.
>
> **Current state, plainly.** Prebuilt, multi-arch (amd64 and arm64) images of the VTA, VTC and mediator are published at `ghcr.io/bmiller59`
> (`vta`, `vtc`, `mediator`), built by this repository's images workflow (real runs of 2026-11-20, [PINS_LOG.md](../PINS_LOG.md)).
> The packages are public and were observed to pull anonymously, and `npm run images:verify` reported VERIFIED for all three (details in [VERIFY.md](VERIFY.md)).
> `pins.json` `images.available` is `true` and records each image's index digest, so **the default path is to pull**: `npm run images:pull`, then `npm run up`.
> **Building locally stays supported** as the fallback (`npm run setup`; for an unsupported architecture, no network, or to see the build) and is the only path for a pin that has not been published yet.
> Setting `images.available` back to `false` makes `IMAGES=auto` behave like `IMAGES=local` again (use `<name>:local`, never pull).

The VTA, VTC and mediator images are Rust release builds. They are heavy once and cheap afterwards: each image is built once, later builds reuse Docker's layer cache, and after that `npm run up` starts in seconds.
The numbers are in one place, [Build requirements](#build-requirements); the other docs link here.

## Build requirements

This is the single source of truth for what a local build needs. Other documents link here instead of repeating the numbers.

| Resource | What a local build needs | Notes |
|---|---|---|
| Disk | **20 GB or more free** on Docker's data root | About 12 GB of BuildKit cache (observed), about 200 MB per image (each pin bump adds one), the VTI clone about 0.9 GB, an exported tar about 0.4 GB. `npm run clean` reclaims it ([below](#reclaiming-disk)). |
| RAM | VTC and mediator: **8 GB or more** for Docker is comfortable, **4 GB** is the floor. **VTA 0.97.0 (with `hcp`): about 18 GB for the build** (a cap of **18g**, so a host with **20 GB or more**) | The build runs in a memory-capped builder (see the cap below). Measured on the VTA 0.97.0 (features `setup,rest,didcomm,tsp,cli-synthesis,aws-secrets,webvh,hcp`): a 12g cap with 2 cargo jobs was OOM-killed after 47 minutes; 12g with 1 job sat at the cap and was stopped after 1h42m; **18g, 4 CPUs, 1 cargo job built in about 1h55m** (cold cache). On a smaller machine do not build the VTA: **pull the published image first** (below). |
| Swap | Some, on a machine with 16 GB or less | The Rust link step (LTO) was OOM-killed on a 16 GB runner without swap ([workflow notes](../.github/workflows/images.yml)). With swap at least as large as the cap, the builder may use up to twice the cap (cap plus swap). |
| Cores | No hard minimum | The default cap is a quarter of the cores, at least 2 when the machine has 4 or more. **One core is very slow**: expect well over an hour per Rust image. |
| Time | **12 to 25 minutes per Rust image** on a 12-core desktop (measured); **about 26 to 29 minutes per build leg** on GitHub-hosted runners with a 12g cap and 16 GB swap (measured: runs 44659883519 and 44663168210); **25 to 40 minutes** on a laptop (an **unmeasured estimate**) | The mediator took about 12 minutes on the 12-core desktop. Later builds reuse the layer cache. |
| Docker Desktop | The VM limit applies, not the laptop's RAM | Docker Desktop (macOS, Windows) runs Docker in a VM; raise its memory and CPUs in Settings > Resources to at least 8 GB. `doctor` reads the VM's numbers from `docker info`. |
| arm64 / Apple silicon | Builds natively; images are per CPU architecture | An image built on arm64 runs on arm64 only. Same disk and RAM needs. |

**The build cap, exactly** (`scripts/lib/build-limits.ts`). The builds run on a resource-limited buildx builder. Default memory cap: **half of the Docker engine's RAM, rounded down to whole GB, never below 6g and never above 12g** (8 GB engine: 6g; 16 GB: 8g; 24 GB or more: 12g). **For a VTA build the default is raised to 18g when the engine has 20 GB or more** (it never exceeds the engine's RAM minus 2 GB; on a smaller host the usual default stays and `images:build` warns that the VTA will probably fail). The VTA is also built with **one cargo job** (`CARGO_BUILD_JOBS=1`; override with `BUILD_CARGO_JOBS=N`): the build adds one `ENV` line after `FROM chef AS builder` to a copy of the upstream Dockerfile, after the `dockerfile-sha256` label is hashed, so the label is still the upstream file's hash and the image gets the label `org.buildathon.cargo-build-jobs`. The checkout is never edited. Expect about 2 hours cold. Default CPUs: a quarter of the cores, **at least 2 when there are 4 or more cores**, at least 1. When the host has swap at least as large as the cap, memory-swap is twice the cap; otherwise it equals the cap (no swap). Override per run with `--memory`, `--cpus` or `--no-limits`, or with `BUILD_MEMORY` / `BUILD_CPUS` / `BUILD_LIMITS=0` in the environment or `.env`; an explicit value always wins over the defaults. The builder's name encodes the limits (and `-sw` for swap), so a change of defaults starts a fresh builder with a cold cache; `npm run clean` removes the old one.

**Checks, exactly.**

- `images:build` **refuses** (override: `--force`) when free disk on Docker's data root is under **10 GB**, or the Docker engine's memory is under **4 GB**; the message lists the fallbacks below. It **warns** when free disk is under **20 GB** (and suggests `npm run clean`), when the cap is under **8g with no swap** for the VTA or VTC, and when the build is limited to **1 CPU**. It also warns when available memory (`MemAvailable`, Linux) is under 4 GB for the VTA and VTC, or under 8 GB for the mediator.
- `images:build` also **warns** (never blocks) before a VTA build when the effective cap, or the engine's memory under `--no-limits`, is under **18g**: the build will probably be OOM-killed or run for hours. The message gives the ways out: `npm run images:pull vta`, add swap, or set `BUILD_MEMORY=18g` (`--memory 18g`) on a machine with 20 GB or more. Swap behind a smaller cap is untested for this build. An explicit `BUILD_MEMORY` is always used as given.
- `npm run doctor` shows the same numbers, only when an image has to be built (not when the images exist, and not with `RUNTIME=binary` or `MODE=farm`): disk under 20 GB warns and under 10 GB fails; Docker memory under 8 GB warns and under 4 GB fails; host RAM under 8 GB warns, and no swap on 16 GB or less warns; a single-core cap warns. On macOS and Windows it makes no claim about the host's RAM (only Linux exposes `/proc/meminfo`) and uses `docker info`; the disk line reads "not measured" when Docker's data root is inside a VM or on a remote engine.

**Pull first (the easy route for everyone).** When `images.available` in `pins.json` is `true`, `npm run images:pull` fetches the pinned VTA and VTC by digest, a few hundred MB instead of a Rust build, and `npm run up` does it for you when no image is present. Build locally only when the images are not published yet, or when you change something. The 0.97.0 VTA image is published, so pulling it avoids the 18g cap a local VTA build needs.

**If the machine is too small.** In order of preference:

1. **Import images built on a stronger machine** of the same CPU architecture: `npm run images:import -- buildathon-images.tar` ([Sharing images you built](#sharing-images-you-built)).
2. **`RUNTIME=binary` with `MODE=local`**: run the VTA and VTC as host binaries you already have, no Docker build ([BINARIES.md](BINARIES.md)).
3. **`MODE=farm`**: use a hosted VTA, nothing runs locally ([FARM.md](FARM.md)).
4. **Prebuilt images**: `npm run images:pull` (published, public and `images.available` is `true`; [PINS.md](PINS.md#where-the-images-come-from)). A pull is a few hundred MB, not a Rust build, so on a small machine try this first.

**GitHub-hosted runners.** `images.yml` and `pins-gate.yml` run on `ubuntu-24.04` (and `ubuntu-24.04-arm`). Per GitHub's documentation, a standard runner in a **public** repository has 4 vCPU, 16 GB RAM and 14 GB SSD; in a **private** repository it has 2 vCPU and 8 GB. These workflows assume the repository is public. Disk is freed and 16 GB of swap is added before building.

**The VTA leg in CI (changed 2026-12-06; NOT yet proven in CI).** The VTA 0.97.0 with the `hcp` feature is far heavier than the 0.95 one. Measured on the local 30 GB builder (a live check on 2026-12-06): a 12g cap with 2 cargo jobs was OOM-killed after 47 minutes; 12g with 1 job sat at the cap for 1h42m and was stopped; **18g, 4 CPUs, 1 job built in about 1h55m**. `images.yml` itself never set a memory cap (the default buildx builder; the "12g cap" in the earlier dry-run notes is `pins-gate.yml`'s `images:build` setting) and ran 4 rustc in parallel. For the VTA leg only it now (a) caps the builder container at 14g of RAM with 30g RAM plus swap in all (`memory-swap` is the total; the 16 GB swap file brings the 14g to 30g, about 2 GB stay for the runner), so a build that needs about 18g spills about 4 GB into swap instead of OOM-killing the runner; (b) sets `CARGO_BUILD_JOBS=1` by adding one `ENV` line after `FROM chef AS builder` in the checked-out upstream Dockerfile (after the `dockerfile-sha256` label is hashed; the image gets the label `org.buildathon.cargo-build-jobs=1`); (c) raises the leg's timeout from 90 to 240 minutes (the 1h55m data point with room for swap; GitHub's maximum is 6 hours). The VTC and mediator legs are unchanged. **Honest limit:** a 16 GB runner has less RAM than the 18g the local build used, so the build is plausible, not shown; swap on the runner SSD is slower than RAM and the leg may exceed 240 minutes or still be killed. Test with a dry run after merging (`images=vta`, `push=false`) before a real publish. If it fails, the same-tier fallbacks are a larger hosted runner label (if the account has one) or building on the 30 GB builder with the 18g cap and pushing by a route the owner approves.

## What a participant does

```sh
npm ci
npm run doctor           # says exactly which images are missing and the command that builds each (with its time)
npm run setup            # builds what your mode needs and is not built yet: VTA + VTC (add -- --tunnel for the mediator)
npm run up
```

`npm run setup` is `images:build needed`: it builds only the missing images for the chosen mode (`-- --tunnel`, `-- --no-vtc`), one after the
other, prints the estimate first, warns if memory is low, and reports how long each took. It is safe to stop and run again. The VTA and VTC are
built from a checkout of the upstream VTI repository next to this one (`git clone ... ../verifiable-trust-infrastructure`, or add `-- --clone`
and the script does it); the mediator needs no checkout but about 8 GB of memory. Requirements, times and what to do on a small machine: [Build requirements](#build-requirements).

Local builds run on a resource-limited buildx builder so they cannot starve or crash the machine (cap, swap and CPU defaults: [Build requirements](#build-requirements); cargo is pinned to that many cores, so its parallel jobs fit in the memory cap; low CPU priority, because `nice` on the docker client alone would not reach the daemon that compiles). Change it per run with `npm run setup -- --memory 8g --cpus 4` (`--no-limits` builds unlimited), or once for all runs by putting `BUILD_MEMORY=8g` and `BUILD_CPUS=4` in `.env` (the environment works too; a flag wins over both). `--force` builds despite the small-machine refusal. Needs `docker buildx`.

To get images without building them yourself, a colleague with the same CPU architecture can send you theirs: see
[Sharing images you built](#sharing-images-you-built).

`npm run up` decides per image, in this order (`scripts/lib/images.ts`):

1. `VTA_IMAGE` / `VTC_IMAGE` / `MEDIATOR_IMAGE` set: that exact image, nothing else is tried.
2. `IMAGES=local`, **or `IMAGES` unset/`auto` while `images.available` is `false`**: only the locally built `<name>:local`. Never touches the network.
3. `IMAGES=auto` while `images.available` is `true` (**today**): the pinned registry image if it is already here, else a local build if you have one, else it **pulls** the pinned registry image (by digest).
4. `IMAGES=registry`: the pinned registry image only (pulled if absent), no fallback to a local build. It also works while `images.available` is `false` (for a fork's or a private registry; `docker login ghcr.io` first if it needs one).

| Variable | Effect |
|---|---|
| `IMAGES=local` | Only locally built images; never touches the network. |
| `IMAGES=registry` | Insist on the registry images (no fallback to a local build). |
| `IMAGE_REGISTRY=host/org` | Pull from another registry or org (a mirror, a fork's packages, a local `registry:2`). Default: `pins.json` `images.registry`. |
| `VTA_IMAGE`, `VTC_IMAGE`, `MEDIATOR_IMAGE` | An exact image (for example one loaded with `docker load`). |

These can go in `.env` or the shell. `npm run reset` removes only the keys the kit wrote to `.env`, so your own lines stay.
Bare `docker compose up` (without `npm run up`) knows nothing of the registry and uses `<name>:local`; use `npm run up`.

`npm run images:pull` pulls the pinned images by digest (`-- --by-digest` refuses anything but the pinned digest). While `images.available` is `false` it prints an explanation and pulls nothing unless `IMAGES=registry` is set.
`npm run images:pull -- --check` shows, without any network, what is present.

### Sharing images you built

Building is the slow part; copying is not. Build once on a fast machine, then share the result with `docker save` / `docker load`, with no registry:

```sh
npm run images:export -- buildathon-images.tar     # on the machine that built (add --tunnel for the mediator, --no-vtc to leave the VTC out)
npm run images:import -- buildathon-images.tar     # on the other machine, same CPU architecture
```

These run `docker save -o` and `docker load -i` on the `<name>:local` images the mode needs. **Verified here:** a `docker save | gzip` then `zcat | docker load` round trip and
the script's `save -o` then `import` on a tiny scratch image (the image ID and labels survived), and `images:export` on the real VTA image (the tar is written, 179 MB).
**Not verified:** a full export and import of all three images onto a second machine, and `up` from images loaded that way (it should be the same, as compose only needs the `:local` tags). Details
that matter: the CPU architecture must match (import warns when it does not; an amd64 tar will not run natively on Apple silicon), and the tar is **unsigned**, so it is exactly as
trustworthy as whoever made it ([VERIFY.md](VERIFY.md)). By hand the same thing is `docker save vta:local vtc:local | gzip > images.tar.gz` and `zcat images.tar.gz | docker load`.

### Sharing images with other projects

Other projects and sessions on the same machine may run these images (a different compose project, a script, a test stack). The contract:

- **Reference the unique version-ref tag or the digest**, e.g. `vta:0.95.0-2c5ecbc1` or `ghcr.io/bmiller59/vta@sha256:...`. Never reference `:local`: it means "whatever this kit last built here" and moves on every build. The bare `<ref8>` tag is stable for a pin too, but the version-ref tag says what it is.
- **The kit never retags, removes or restarts anything a container uses.** `images:pull` and `images:build` leave a tag alone whose image any container (running or stopped, any project) uses, and say who uses it; `npm run clean` refuses such images and never considers images without the kit's labels; `npm run down`, `reset` and `pins:verify` name this checkout's own compose project explicitly (`docker compose -p <project>`) so they only touch its containers and volumes (a test checks that no script calls `docker compose` without it, and that nothing removes containers by name pattern). `--force` on `images:build` and `images:pull` is the one deliberate override.
- **On a pin bump** a new tag pair appears (`<name>:<new ref8>`, `<name>:<new version>-<new ref8>`) next to the old ones. The old tags stay until `npm run clean -- images --apply`, and even then only when no container uses them. A consumer that references its own tag keeps working; to adopt the new pin, change its reference to the new version-ref tag or digest and recreate its containers yourself.

## Reclaiming disk

Local builds leave things behind. `npm run clean` lists them and, only with `--apply`, removes them. It is a dry run by default, prints every item with its size and a total per scope and overall, and never touches an image that **any container uses** (running or stopped, of any project on this machine; shown as `in use by <container> (<compose project>)`), `:local`, the pinned tag, or anything it did not create (images without the kit's `org.buildathon.*` labels are never considered, so another project's `vta` stays). Superseded tags are removed by untagging one tag (`docker image rm <tag>`, never `-f`). Old-name images (`*-buildathon`, see [Renamed images](#renamed-images)) are listed on every run as "legacy name" and removed only by `npm run clean -- images --apply`, again only when unused.

| What | Typical size | Scope |
|---|---|---|
| BuildKit cache of the resource-limited builders (`buildathon2-*`) | about 12 GB observed | `cache` |
| Each superseded image (`vta`/`vtc`/`mediator:<old ref8>` or `:<old version>-<ref8>`) | about 180-200 MB | `images` |
| Each orphan source export `vti-XXXXXX` in `$TMPDIR` or `/tmp` (an interrupted build; `images:build` now removes its own on Ctrl-C and SIGTERM) | about 70 MB | `source` |
| The VTI clone `../verifiable-trust-infrastructure` | about 0.9 GB | `checkout` |
| `buildathon-images.tar` from `images:export` | 0.4 GB and up | `tars` |

```sh
npm run clean                       # dry run of images, cache, source
npm run clean -- --apply            # remove them (asks in a terminal; --yes skips the question)
npm run clean -- images --apply     # only the superseded images
npm run clean -- tars --path ~/Downloads --apply
npm run clean -- stack              # what `npm run reset` does (deletes keys): named explicitly, asks first
npm run clean -- checkout --include-checkout   # deletes the VTI clone; you type its directory name; refused if it has local work
```

**The cache is the expensive one to lose.** After the `cache` scope removes a builder or its cache (`--prune-current`, `--remove-current`), the next `images:build` is cold: expect the cold times in [Build requirements](#build-requirements) (12 to 40 minutes per image). By default the builder your next build would use is kept (if your current settings name a builder that does not exist yet, the most recently used one counts as current) and only the others go. `images:build` prints "N superseded images, X MB reclaimable" when old images exist.

Volumes of other checkouts (`<other-dir>_vta-data` and the like) are listed, never removed; the output gives the `docker volume rm` command to run by hand once you have checked nothing uses them. Without a terminal (CI, a pipe) nothing is asked: `--apply` then needs `--yes`, and the checkout is never deleted.

## The registry design

Everything below is how the prebuilt images work now that `images.available` is `true`.

### Image names and tags

`pins.json` stays the single source of truth. Every image has two tags, both derived from its pin (one helper, `scripts/lib/image-tags.ts`, used by `images:build`, `images:pull` and `npm run clean`):

- `<ref8>`: the first 8 characters of the pinned upstream commit.
- `<version>-<ref8>`: the pinned version plus that, e.g. `0.95.0-2c5ecbc1`.

There is **no `latest`**: a moving tag defeats pinning. The digest in `pins.json` is the verified reference; tags are labels for people.

| Image | Name | Pin | Tags | Registry example |
|---|---|---|---|---|
| VTA | `vta` | `vti.vta` (0.111.0) | `34414d8f`, `0.111.0-34414d8f` | `ghcr.io/bmiller59/vta:0.111.0-34414d8f` (published 2026-12-24, run 51681620093; digest in `pins.json`) |
| VTC | `vtc` | `vti.vtc` (0.58.0) | `34414d8f`, `0.58.0-34414d8f` | `ghcr.io/bmiller59/vtc:0.58.0-34414d8f` (published 2026-12-24, run 51692675492; digest in `pins.json`) |
| mediator | `mediator` | `messaging.mediator` (0.57.0) | `f00e34d5`, `0.57.0-f00e34d5` | `ghcr.io/bmiller59/mediator:0.57.0-f00e34d5` (published 2026-12-04; digest in `pins.json`) |

Where each tag exists:

- **Built locally** (`images:build`): `<name>:<ref8>`, `<name>:<version>-<ref8>` and `<name>:local`. A `VTI_LOCAL=1` working-tree build is only `:local`.
- **Pulled** (`images:pull`): pulled by digest, then, only when the image reports exactly the pinned digest, tagged locally `<name>:<ref8>` and `<name>:<version>-<ref8>` (the mediator included, so it needs no hand-tagging; running the pull again re-applies the tags to an image that is already here). A pulled image is **never** tagged `:local`: that tag means "built here by `images:build`", `IMAGES=local` keeps meaning that, and a pull must not overwrite your own build. `npm run up` does not need `:local` for a pulled image: it runs the pinned digest reference. (Plain `docker compose up` outside `npm run up` falls back to `:local`; set `VTA_IMAGE=vta:0.95.0-2c5ecbc1` etc., or build.) A pin without a recorded digest is pulled by tag, unverified, and is not tagged locally.
- **Tags in use are never moved.** Before `images:pull` or `images:build` points a tag at a different image, the kit asks Docker (read-only: `docker image inspect`, `docker ps -a`) whether any container, running or stopped, of any compose project, was created from the image the tag points to now. If so the tag is left alone and the output names the containers (name and compose project) and the way on: use the unique `<version>-<ref8>` tag or the pinned digest, stop those containers and re-run, or pass `--force`. `images:build` refuses before it starts building; `images:pull` skips only that tag, reports it, and still succeeds, because `up` and `images:verify` use the pinned digest reference (`<registry>/<name>@sha256:...`), which does not depend on any short tag. A tag that already points at the pulled image is never a move, so re-running a pull is always fine.
- **In the registry**: the publish workflow pushes both tags on the same multi-arch index from now on. The images published on 2026-11-20 carry only the `<ref8>` tag; the next publish adds `<version>-<ref8>`. Until then, refer to a published image by its digest (what `images:pull` does) or by `<ref8>`.
- **`npm run clean`** treats both forms of the current pin as kept, and both forms of any older pin as superseded.

(The Farm portal's image names, such as `0.72.0-26d0da81`, follow the same `<version>-<ref8>` form but are the Farm's own images, see [FARM.md](FARM.md).)

`pins.json` `images.<kind>.digest` is the multi-arch index digest, recorded on 2026-11-20 from the first real publish runs (and checked against the live registry). `images:pull` and `up` pull by
digest (`<registry>/<name>@sha256:...`), so a moved tag cannot change what runs. A pin advance that has no recorded digest yet (`null`) pulls by tag and
`pins:check` warns "no digest in pins.json" (`images:pull -- --by-digest` refuses the tag fallback).

### Renamed images

Until 2026-11 the images were called `vta-buildathon`, `vtc-buildathon` and `mediator-buildathon`; they are now `vta`, `vtc` and `mediator` (registry `ghcr.io/bmiller59/vta` and so on, local `vta:<ref8>`, `vta:<version>-<ref8>`, `vta:local`). The short names are safe locally because the kit only ever touches an image that carries its `org.buildathon.*` labels: `images:build` refuses to move an existing `:local` (or other target) tag whose image lacks them (another project's `vta:local`), unless you pass `--force`, and `npm run clean` never lists or removes an image without them. The names come from one place, `pins.json` (`vti.vta.image`, `vti.vtc.image`, `messaging.mediator.image`), so the next rename is those three fields (a test checks that `docker-compose.yml` and the workflow agree).

Migration and deprecation path:

- New names are introduced first; **nothing removes the old ones automatically.** Other projects may still reference `vta-buildathon:...` locally or `ghcr.io/bmiller59/vta-buildathon` in the registry, so the old names keep working until the owner decides.
- The old packages `ghcr.io/bmiller59/*-buildathon` stay in the registry until the owner deletes them by hand (GitHub, Packages, Package settings, Delete). The kit never deletes a package.
- The old local names (`*-buildathon:<tag>`, only images carrying the kit labels) are listed by `npm run clean -- images` as "legacy name" candidates, removed only with that explicit scope plus `--apply`, one tag at a time, and only when no container (running or stopped, any project) uses them. A plain `npm run clean` only lists them.
- The packages were created by the 2026-11-20 publish of the 0.83/0.31 pin and are public (checked anonymously); the 0.95/0.43 pin was published on 2026-12-04 and is public too. A new GHCR package starts private, so a fork sets it public once (organiser step, see "What an organiser does"). Setting `pins.json` `images.available` to false makes the kit build locally.

### Checks

`npm run pins:check` reads the labels of a pulled image: the upstream ref label (`org.buildathon.vti-ref` or
`org.buildathon.mediator-ref`) must equal the pin, the VTA's `org.buildathon.vta-features` must equal the pinned list (it includes
`tsp`), and, if a digest is recorded, the local copy must have that digest. Other labels the workflow sets:
`org.opencontainers.image.source` (this repository, which is what links the package to it on GHCR), `.revision` (this repo's commit that
built it), `.licenses` (Apache-2.0, the licence of the software built in), `.version`, `org.buildathon.pinned-ref` and
`org.buildathon.upstream-source`.

For a future `doctor`: `scripts/lib/images.ts` exports `imageStatus(imageSpecs(pins()), realDocker, currentMode())`, which returns
per image `ready | pullable | missing` with a fix command, and pulls nothing.

### Checking the images

Pulling is not trusting. `npm run images:verify` checks a pulled image against `pins.json` and the workflow's signature and attestations, and `npm run images:pull -- --by-digest` pulls only by the pinned digest. How, and what that does and does not prove: [VERIFY.md](VERIFY.md). The workflow attaches an SBOM, a build provenance attestation and a keyless cosign signature (jobs `attest` and `sign`); the real push runs of 2026-11-20 against `ghcr.io/bmiller59` had both succeed, and `images:verify` then reported VERIFIED for all three (digest, GitHub attestation naming this repository's `images.yml`, labels, SBOM). The `cosign` signature check was SKIPPED on that machine because `cosign` was not installed (the attestation covers the signature there); install `cosign` to run it too.

## What an organiser does: publishing

The first real publish runs were on 2026-11-20 (VTA run 44825863735, VTC run 44827253709, mediator run 44827602054; digests in [PINS_LOG.md](../PINS_LOG.md)); the packages are public under the `bmiller59` account. Publishing is only needed again after a pin advances or a fork wants its own images: run the workflow, record the new digests in `pins.json`, run `images:verify`, then commit.

Publishing happens in GitHub Actions with the built-in `GITHUB_TOKEN` (`packages: write`). No personal token is involved, and no
credential is stored in this repository. (A personal token needs the `write:packages` scope; the `gh` token on the organiser's
machine may lack it. The alternative is `gh auth refresh -s write:packages`, then a manual `docker login ghcr.io` and push. The workflow
route is preferred because the images are then built from a clean checkout, labelled, multi-arch and recorded.)

### First run

1. **Check the owner can create public packages** (Packages settings of the account or organisation; public packages on GHCR are free of charge and the repository is public). Without
   this, the first push fails with a permission error. A fork under another owner sets `IMAGE_REGISTRY` and `VERIFY_REPO`.
2. **Actions must be enabled** for the repository, and workflows may need "Read and write permissions" under Settings > Actions > General >
   Workflow permissions (the workflow requests `packages: write` itself, but an organisation policy can cap it).
3. **Dry run first.** Actions > images > Run workflow, `images` = `vta` (the quickest to learn from), `push` = **false**. This builds on the
   native amd64 and arm64 runners, runs `--version` and checks the labels, and pushes nothing.
4. **Publish.** Run it again with `push` = true and `images` = `all`, or push a tag named `images-<date>`. Expect roughly 25 to 45
   minutes per image on GitHub's 4-vCPU runners (an estimate, not measured), in parallel. See the timeout notes at the top of the workflow.
5. **Make the packages public.** New packages are **private** by default. For each of the three: GitHub > the owner's Packages > the package >
   Package settings > Change visibility > Public. Because the images carry the `org.opencontainers.image.source` label for this repository,
   the package is linked to the repository automatically on first push; if it is not, use "Connect repository" on the package page.
   (Linking is also what lets the repository's Actions keep pushing new versions.)
6. **Check the signatures, then record the digests.** First `npm run images:pull`, then `npm run images:verify` (needs `gh` or `cosign`; [VERIFY.md](VERIFY.md)): expect `INCOMPLETE` only for the missing digest, and no `FAIL`. The run's summary lists each image's digest and a `jq` command that sets it in `pins.json`; the same data is
   the `images-digests` artifact. Commit the change (`git commit -s`) so participants pull by digest, and run `images:verify` again: now it can say `VERIFIED`.
7. **Verify from a clean machine**, with no local images: `docker logout ghcr.io` (the package is public, no login should be needed), then
   `npm ci && npm run images:pull && npm run pins:check && npm run up && npm run hello`. On an arm64 machine (Apple silicon, an arm64 server)
   as well as amd64: the arm64 image is built on a native arm64 runner and is **untested** until someone does this.

### When pins advance

Advance a pin per [PINS.md](PINS.md). The publish then runs by itself, and the digest record is prepared for a maintainer to commit
(2026-12-07; written and statically checked, not yet run on GitHub, see below):

1. **The bump PR** sets the moved images' `images.<kind>.digest` to `null` and `images.available` to `false` (as the past bumps did), so
   nobody pulls the old image under the new pin.
2. **After it merges**, `.github/workflows/images-publish.yml` (on a push to `main` that changes `pins.json`) runs
   `npm run images:after-bump -- plan` and dispatches `images.yml` (`push: true`) for each image whose digest is null or whose pin moved
   while its digest stayed: one run per image, `all` only when all three moved.
3. **When that publish succeeds**, `.github/workflows/images-record.yml` checks the run (this repository's `images.yml` on `main`), checks
   each reported digest against the pin on `main` and against the registry (the tag must resolve to it), writes the change in the runner
   only and opens an issue titled `Record image digests: ...` with the verified digests, the diff and the commands to apply it. A second
   publish (the VTC after the VTA) adds a comment to the same open issue. The diff is also kept as the `record-<run id>` artifact.
4. **A maintainer applies it** with the commands in the issue: `npm run images:after-bump -- record ... --apply` writes
   `images.<kind>.digest`, `images.available` (`true` once all three digests are recorded, never set back to `false`) and `images.why`,
   with one [PINS_LOG.md](../PINS_LOG.md) line per image; they check `git diff` against the issue, commit with `git commit -s` under their
   own identity and open the pull request. Its `test` and `pins-gate` checks run as on any pull request; `pins-gate` pulls the new digests
   and runs `images:verify`. Close the issue when it merges.

**Why the workflow does not commit:** every commit on `main` and on a pull request branch carries a `Signed-off-by` from a person.
A sign-off is a personal certification under the Developer Certificate of Origin, so no bot writes
one on anyone's behalf, and no bot-authored commit lands without one. The workflow does every check; the maintainer only applies, reviews
and signs.

**Do not announce a pin bump until that record pull request has merged.** Until then the pins name an image that `IMAGES=auto` cannot
pull, so everyone who runs `npm run up` builds it locally (about 2 hours and an 18g memory cap for the VTA 0.97.0).

Both workflows have a manual dry run (Actions > the workflow > Run workflow, `dry_run` defaults to true): `images-publish` prints the plan
and the `gh workflow run` commands it would use; `images-record` takes an `images.yml` run id, does every check, shows the change and
uploads it as an artifact, and opens no issue. Locally: `npm run images:after-bump -- plan --base <rev>` and
`npm run images:after-bump -- record --digests images-digests.json --run <id> --run-pins <pins.json at that run's commit>` (add `--apply` to write).
What is proven: the plan, replayed on the past bump commits, picks `vta` for `2ca1cd9` and `all` for `abfad8b` and `29ba0e0`; the
record, replayed on the `images-digests` artifact of run 47728675080 against the pins of `2ca1cd9`, writes the same VTA digest that was
recorded by hand. Not proven: the dispatch, the `workflow_run` trigger and the issue, because these triggers only run from `main`; run each
dry run once after merging.

To publish by hand instead (a fork, or a rerun), run the workflow (Actions > images, or tag `images-<date>`); `images-record` records only
`workflow_dispatch` runs on `main`, so record a tag-triggered run by hand. The tags in the
registry change with the ref and version, so an old tag stays available for those who need it. The images are for development only: the mediator is
open-ACL by design and the VTA stores a plaintext seed ([MODES.md](MODES.md), [SECURITY.md](SECURITY.md)).

### If something fails

| Symptom | Likely cause |
|---|---|
| Push fails with 403 or "denied" at the first push | The owner cannot create public packages (step 1), or a policy caps the token's permissions (step 2). |
| `permission_denied: read_package` when pushing a package that already exists | The package was pushed by hand, so the repository's workflow token has no access to it. Either delete that package and let the workflow create it, or open the package settings, "Manage Actions access", and add this repository with the Write role. Seen on the first real run. |
| `cannot allocate memory` or "the runner has received a shutdown signal" during a Rust build | The runner ran out of memory. The build job adds 16 GB of swap before building (a 16 GB runner without swap was OOM-killed in the Rust link step), and the VTA leg caps its builder at 14g RAM / 30g with swap and one cargo job (see "The VTA leg in CI" above); if it still happens, build fewer images per run (`images=vta`, then `vtc`, then `mediator`). |
| arm64 jobs wait for ever | The `ubuntu-24.04-arm` runner is not available to the account. See the QEMU fallback in the workflow comments (hours, not minutes), or publish amd64 only. |
| A build leg is cancelled at its timeout | The runner was slower than the estimate. Raise `timeout` in the plan step, and record the real time in this file. |
| `fetch ... origin <sha>` fails in the VTA or VTC leg | The pinned commit is not reachable from the upstream repository (force-pushed or deleted). Re-pin ([PINS.md](PINS.md)). |
| `pull access denied` for a participant | A stale `docker login ghcr.io` token (`docker logout ghcr.io`), the package was made private again (step 5), or `IMAGE_REGISTRY` points elsewhere. Build locally as a fallback (`npm run setup`). |
| `no matching manifest for linux/...` | A CPU architecture that was not built (only amd64 and arm64 are). |
| `pins:check` reports a digest drift | The registry tag moved or the local copy is old: `npm run images:pull -- vta --force`. |

## What is verified and what is not

Verified here (no network, no registry):

- `images.available` false/true: `IMAGES=auto` resolves to the local build and never pulls while false; flipping it to true gives the earlier behaviour (unit tests, both ways); `images:pull` prints the explanation;
  `doctor` puts the local build command first; `npm run setup` plans only the missing images for the mode (unit tests; the build itself is the pre-existing `images:build`);

- the resolution logic and its fallbacks, the friendly pull errors, the label and digest checks (unit tests, `scripts/test/images.test.ts`);
- `images:verify` and `images:compare` against a mocked `docker`/`gh`/`cosign` (`scripts/test/verify.test.ts`), and live against the local images (labels only; the hand-pushed stopgap images correctly fail `label origin`);
- the workflow file parses, its permissions are read-only except `packages: write` on the publishing jobs and `id-token`/`attestations: write` only on `attest` and `sign`, every action is pinned to a
  commit SHA, no expression is interpolated into a script, and its plan step, run locally against `pins.json`, produces the expected
  six build legs (`scripts/test/images-workflow.test.ts`);
- `npm run images:pull` against an unreachable registry fails with the friendly message and the local build named; `npm run up` with
  local images starts a working VTA and `npm run hello` passes.

**Verified live on 2026-11-20 (the real publish runs):** the workflow's `attest` and `sign` jobs succeeded for all three images; the index digests in the job logs equal the live registry manifests; `gh attestation verify` (through `images:verify`) accepts each image with the identity `bmiller59/openvti-starter/.github/workflows/images.yml`; digest, label and SBOM checks pass on a pulled amd64 copy; the packages pull anonymously (observed by another agent with an empty Docker config); `images:pull -- --by-digest` pulls the pinned digest.

**Not verified:** the `cosign verify` path (`cosign` was not installed, so that check was SKIPPED; the attestation covers the signature); that the arm64 images start and work (they were built and indexed but only amd64 was run); a full `pins:verify` gate (pull, `up`, `e2e`) against the pulled images; build times of the mediator and arm64 legs on the runners (VTA and VTC legs measured at about 26 to 29 minutes); that the actions' pinned versions behave as written beyond these runs; `actionlint` was not available, so only the YAML parse and a shell syntax check stood in for it.
