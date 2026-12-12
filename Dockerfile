FROM node:22-bookworm-slim

ENV BIND_HOST=0.0.0.0 \
    DEBIAN_FRONTEND=noninteractive \
    DISPLAY=:1 \
    X11_DISPLAY=:1 \
    DISPLAY_SOURCE=x11 \
    DISPLAY_SIZE=1440x900 \
    DISPLAY_FPS=20 \
    PORT=3000

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      ffmpeg \
      openssh-client \
      xauth \
      x11-utils \
      xvfb \
      openbox \
      libgl1-mesa-dri \
      mesa-utils \
      fonts-dejavu-core \
      build-essential \
      python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY . .
RUN chmod +x scripts/askpass.sh scripts/start.sh \
    && mkdir -p /app/data /tmp/.X11-unix

EXPOSE 3000

CMD ["/app/scripts/start.sh"]
