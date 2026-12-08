FROM node:24-bookworm-slim

# Core developer toolchain + Japanese fonts inside isolated zero-credential sandbox
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    fonts-noto-cjk \
    git \
    jq \
    python3 \
    python3-pip \
    ripgrep \
    openssh-client \
    && rm -rf /var/lib/apt/lists/*

# Install pnpm globally
RUN corepack enable && corepack prepare pnpm@12.14.0 --activate

# Install GitHub CLI (gh)
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
    && chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/*

# Pre-install Playwright + Chromium globally in a shared path accessible to non-root `kovin`
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
ENV NODE_PATH=/usr/local/lib/node_modules
RUN npm install -g playwright@1.52.0 \
    && playwright install --with-deps chromium \
    && chmod -R a+rX /ms-playwright \
    && rm -rf /var/lib/apt/lists/* /root/.npm

# Non-root sandbox user
RUN useradd -m -s /bin/bash kovin \
    && mkdir -p /workspace /artifacts \
    && chown -R kovin:kovin /workspace /artifacts

USER kovin
WORKDIR /workspace

# Keep container alive for Control Plane exec delegation
CMD ["sleep", "infinity"]
