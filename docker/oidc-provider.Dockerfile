# Builds the OIDC provider (`vti-oidc-provider`) from a verifiable-trust-infrastructure checkout.
# It is a separate service from the VTA: neither the VTA nor the VTC image contains it, and it holds no VTA credential
# (the VTA only provisions its DID once, at setup).
#
#   npm run images:build oidc-provider            (the supported way: pins.json vti.oidcProvider.ref, labels, tags)
#   docker build -f docker/oidc-provider.Dockerfile -t oidc-provider:local /path/to/verifiable-trust-infrastructure
#
# Default features are kept (the `keyring` feature is compiled in; the container always runs the plaintext secret store,
# which the stack opts into with allow_plaintext, dev only). The runtime image therefore carries libdbus like the VTC image.
ARG VTI_REF=unknown
# Keep RUST_VERSION equal to rust-toolchain.toml at the pinned ref.
ARG RUST_VERSION=1.100.1
FROM rust:${RUST_VERSION}-bookworm AS builder
RUN apt-get update && apt-get install -y --no-install-recommends clang cmake libdbus-1-dev libssl-dev pkg-config \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
# Limit cargo to BUILD_JOBS parallel rustc processes. The workspace release profile uses LTO and codegen-units=1, and at
# the default (one job per CPU) the amd64 build on the hosted 4-vCPU, 16 GB runner ran out of memory and the runner was
# lost (images.yml run 51697245711, 2026-12-24). Raise it for a faster local build on a big machine:
# --build-arg BUILD_JOBS=4 (build time grows when it is 1).
ARG BUILD_JOBS=1
ENV CARGO_BUILD_JOBS=$BUILD_JOBS
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry,id=oidc-cargo-registry \
    --mount=type=cache,target=/build/target,id=oidc-cargo-target,sharing=locked \
    cargo build --release --locked --package vti-oidc-provider \
    && cp target/release/vti-oidc-provider /build/provider-bin

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 libdbus-1-3 wget \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 1000 --system --home-dir /var/lib/oidc --create-home --shell /usr/sbin/nologin oidc
COPY --from=builder /build/provider-bin /usr/local/bin/vti-oidc-provider
USER oidc
EXPOSE 8443
ENTRYPOINT ["/usr/local/bin/vti-oidc-provider"]
