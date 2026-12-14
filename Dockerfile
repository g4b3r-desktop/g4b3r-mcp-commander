FROM node:24-trixie-slim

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
        ninja-build \
        novnc \
        openssh-client \
        pkg-config \
        python3-mpv \
        python3-pyside6.qtwidgets \
        ripgrep \
        scrot \
        vulkan-tools \
        vulkan-validationlayers \
        websockify \
        x11vnc \
        xauth \
        xterm \
        ffmpeg \
        xfce4 \
        xfce4-terminal \
        xfonts-base \
        xvfb \
    && rm -rf /var/lib/apt/lists/*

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
RUN install -d -m 0755 -o node -g node /workspace
COPY docker/start-desktop.sh /usr/local/bin/start-desktop
RUN chmod 0755 /usr/local/bin/start-desktop

USER node

EXPOSE 3333
ENTRYPOINT ["/usr/local/bin/start-desktop"]
