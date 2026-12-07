# One image for both demo schools (docker-compose.yml runs it twice, with different settings).
#
# It downloads the prebuilt vta-agent-memory release binary (built with the `hcp` feature) for the build's CPU,
# checks it against the release's SHA256SUMS, and fails the build if it does not match. No Rust toolchain is needed.
#
#   PLUGIN_VERSION   the release tag to download (default below)
#   PLUGIN_REPO      the GitHub repository that publishes it
#
#   docker compose build --build-arg PLUGIN_VERSION=<another tag>
FROM node:20-slim

ARG PLUGIN_VERSION=v0.8.4-fork.14
ARG PLUGIN_REPO=albertoleon7794/vta-agent-memory
# Set by BuildKit for the platform being built: amd64 or arm64.
ARG TARGETARCH

# Runtime libraries the Linux binary needs: libdbus-1 (linked by its keyring dependency, even with the file key
# store) and ca-certificates (its HTTPS calls). curl is only for the download and is removed again.
RUN set -eu; \
    case "${TARGETARCH:-$(dpkg --print-architecture)}" in \
      amd64) target=x86_64-unknown-linux-gnu ;; \
      arm64) target=aarch64-unknown-linux-gnu ;; \
      *) echo "no vta-agent-memory release binary for ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates libdbus-1-3 curl; \
    asset="vta-agent-memory-${target}.tar.gz"; \
    base="https://github.com/${PLUGIN_REPO}/releases/download/${PLUGIN_VERSION}"; \
    tmp="$(mktemp -d)"; cd "$tmp"; \
    curl -fsSL -o "$asset" "$base/$asset"; \
    curl -fsSL -o SHA256SUMS "$base/SHA256SUMS"; \
    grep " ${asset}\$" SHA256SUMS > CHECK; \
    test "$(wc -l < CHECK)" -eq 1; \
    sha256sum -c CHECK; \
    tar -xzf "$asset" vta-agent-memory; \
    install -m 0755 vta-agent-memory /usr/local/bin/vta-agent-memory; \
    cd /; rm -rf "$tmp"; \
    apt-get purge -y --auto-remove curl; \
    rm -rf /var/lib/apt/lists/*; \
    vta-agent-memory --version

WORKDIR /app
# One dependency: the Anthropic SDK, for the form filled by a Claude model (hcp-site/model-fill.mjs), pinned by the
# lockfile. It is used only when ANTHROPIC_API_KEY is set at run time; the image holds no key.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY lib/ lib/
COPY hcp-site/server.mjs hcp-site/session.mjs hcp-site/page.mjs hcp-site/qr.mjs hcp-site/model-fill.mjs hcp-site/

# /visits holds one home folder per visit, each with that visit's own keys. docker-compose.yml puts it on a volume.
RUN mkdir -p /visits && chown node:node /visits
USER node

ENV HCP_SITE_PLUGIN=/usr/local/bin/vta-agent-memory \
    HCP_SITE_HOME=/visits \
    HCP_SITE_HOST=0.0.0.0 \
    VTI_SECURE_STORE=file

CMD ["node", "hcp-site/server.mjs"]
