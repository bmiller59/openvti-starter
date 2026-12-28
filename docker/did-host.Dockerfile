# Builds the DID hosting server (`did-hosting-daemon`, affinidi/affinidi-webvh-service) used to publish the did:webvh
# DIDs the VTA mints for other people's apps: a wallet's per-app identity and the OIDC provider's own DID. No published
# image of it is current, so this kit builds it. It runs self-managed (its own keys, no VTA account of its own).
#
#   npm run images:build did-host            (pins.json vti.didHost.ref, labels, tags)
#   docker build -f docker/did-host.Dockerfile --build-arg DID_HOST_REF=<commit> -t did-host:local docker
#
# Built without the `ui` feature (no web console, so no Node.js).
ARG RUST_VERSION=1.95.0
FROM rust:${RUST_VERSION}-bookworm AS builder
RUN apt-get update && apt-get install -y --no-install-recommends clang cmake libdbus-1-dev libssl-dev pkg-config git \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
ARG DID_HOST_REPO=https://github.com/affinidi/affinidi-webvh-service.git
ARG DID_HOST_REF
RUN test -n "${DID_HOST_REF}" \
    && git init -q . \
    && git remote add origin "${DID_HOST_REPO}" \
    && git fetch -q --depth 1 origin "${DID_HOST_REF}" \
    && git checkout -q FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = "${DID_HOST_REF}"
ARG BUILD_JOBS=2
ENV CARGO_BUILD_JOBS=$BUILD_JOBS
RUN cargo build --release --locked -p did-hosting-daemon \
      --no-default-features --features keyring,store-fjall,did-methods

FROM debian:bookworm-slim
ARG DID_HOST_REF=unknown
LABEL org.opencontainers.image.source="https://github.com/affinidi/affinidi-webvh-service" \
      org.opencontainers.image.title="openvti-starter did-host" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.buildathon.did-host-ref="${DID_HOST_REF}"
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 libdbus-1-3 curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 1000 --system --home-dir /var/lib/did-host --create-home --shell /usr/sbin/nologin didhost
COPY --from=builder /src/target/release/did-hosting-daemon /usr/local/bin/did-hosting-daemon
USER didhost
EXPOSE 8534
ENTRYPOINT ["/usr/local/bin/did-hosting-daemon"]
