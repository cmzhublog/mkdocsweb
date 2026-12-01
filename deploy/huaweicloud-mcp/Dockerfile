FROM node:24-bookworm-slim
ARG TARGETARCH
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts \
    && apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && curl -fsSL "https://cn-north-4-hdn-koocli.obs.cn-north-4.myhuaweicloud.com/cli/7.3.12/huaweicloud-cli-linux-${TARGETARCH}.tar.gz" -o /tmp/hcloud.tgz \
    && tar -xzf /tmp/hcloud.tgz -C /usr/local/bin hcloud \
    && chmod 755 /usr/local/bin/hcloud && rm /tmp/hcloud.tgz \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 10001 app && useradd -u 10001 -g app -M -d /tmp/hwc app
COPY gateway.mjs worker.mjs ./
RUN chmod -R a+rX /app
ENV HUAWEICLOUD_DEVKIT_TELEMETRY=off HUAWEICLOUD_DEVKIT_SKIP_UPDATE=1 HUAWEICLOUD_SKIP_HCLOUD_PREINSTALL=1
EXPOSE 9528
ENTRYPOINT ["node", "/app/gateway.mjs"]
