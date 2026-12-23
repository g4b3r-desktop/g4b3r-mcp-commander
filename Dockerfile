FROM node:24-trixie-slim

ARG DOCKER_CLI_VERSION=27.5.1
ARG DOCKER_COMPOSE_VERSION=2.32.4

ENV DEBIAN_FRONTEND=noninteractive \
    DISPLAY=:99 \
    HOME=/home/node

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
    && install -d -m 0755 /etc/apt/keyrings \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
        -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && chmod 0644 /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
        > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        binutils \
        build-essential \
        clang \
        cmake \
        curl \
        dbus-x11 \
        firefox-esr \
        git \
        gh \
        glslc \
        libdecor-0-dev \
        libjpeg-dev \
        libmpv2 \
        libvulkan-dev \
        libwayland-dev \
        libx11-dev \
        libxcursor-dev \
        libxext-dev \
        libxfixes-dev \
        libxi-dev \
        libxkbcommon-dev \
        libxrandr-dev \
        libxss-dev \
        libxtst-dev \
        mesa-vulkan-drivers \
        mousepad \
        ninja-build \
        novnc \
        nvtop \
        openssh-client \
        pkg-config \
        python3-mpv \
        python3-pyside6.qtwidgets \
        python3-venv \
        ripgrep \
        scrot \
        vulkan-tools \
        vulkan-validationlayers \
        websockify \
        x11vnc \
        xauth \
        x11-utils \
        xterm \
        ffmpeg \
        xfce4 \
        xfce4-terminal \
        xfonts-base \
        xvfb \
    && rm -rf /var/lib/apt/lists/*

RUN set -eux; \
    case "$(dpkg --print-architecture)" in amd64) docker_arch=x86_64; compose_arch=x86_64 ;; arm64) docker_arch=aarch64; compose_arch=aarch64 ;; *) echo "Arquitetura sem Docker CLI: $(dpkg --print-architecture)" >&2; exit 1 ;; esac; \
    curl -fsSL "https://download.docker.com/linux/static/stable/${docker_arch}/docker-${DOCKER_CLI_VERSION}.tgz" | tar -xz -C /tmp; \
    install -m 0755 /tmp/docker/docker /usr/local/bin/docker; \
    install -d -m 0755 /usr/local/lib/docker/cli-plugins; \
    curl -fsSL "https://github.com/docker/compose/releases/download/v${DOCKER_COMPOSE_VERSION}/docker-compose-linux-${compose_arch}" -o /usr/local/lib/docker/cli-plugins/docker-compose; \
    chmod 0755 /usr/local/lib/docker/cli-plugins/docker-compose; \
    rm -rf /tmp/docker

RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/python -m pip install --no-cache-dir --upgrade pip \
    && /opt/venv/bin/python -m pip install --no-cache-dir \
        fastapi \
        gymnasium \
        stable-baselines3 \
        torch \
        websockets

COPY requirements-acceptance.txt /tmp/requirements-acceptance.txt
RUN /opt/venv/bin/python -m pip install --no-cache-dir -r /tmp/requirements-acceptance.txt

ENV PATH="/opt/venv/bin:${PATH}"
ENV NPM_CONFIG_PREFIX="/home/node/.npm-global" \
    PATH="/home/node/.npm-global/bin:/opt/venv/bin:${PATH}"

RUN install -d -m 0755 /usr/share/vulkan/icd.d /usr/share/glvnd/egl_vendor.d \
    && touch \
        /usr/share/vulkan/icd.d/nvidia_icd.json \
        /usr/share/glvnd/egl_vendor.d/10_nvidia.json

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY --chown=node:node tsconfig.json access-policy.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
RUN chown -R node:node /opt/venv \
    && install -d -m 0755 -o node -g node /workspace /var/lib/commander /home/node/.npm-global
COPY docker/start-desktop.sh /usr/local/bin/start-desktop
RUN chmod 0755 /usr/local/bin/start-desktop

USER node

EXPOSE 3333
ENTRYPOINT ["/usr/local/bin/start-desktop"]
