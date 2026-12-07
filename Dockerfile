# syntax=docker/dockerfile:1
ARG GO_IMAGE=golang:1.26.11-alpine3.24
ARG RUNTIME_IMAGE=alpine:3.25.0
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS build
ARG TARGETOS=linux
ARG TARGETARCH
ARG APP_VERSION
ARG BUILD_TIME=unknown
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
    go build -buildvcs=false -trimpath \
    -ldflags "-s -w -X main.appVersion=${APP_VERSION:-$(cat VERSION)} -X main.buildTime=${BUILD_TIME}" \
    -o /out/hamster-toolbox ./cmd/hamster-toolbox

FROM ${RUNTIME_IMAGE} AS runtime
# The stable distribution supplies security updates for media libraries.
# In particular use 7-Zip >=26.06, not the older p7zip implementation.
RUN apk add --no-cache ca-certificates tzdata bash ffmpeg imagemagick exiftool \
        '7zip>=26.06' font-noto-cjk \
    && addgroup -g 10001 toolbox \
    && adduser -D -u 10001 -G toolbox -h /data/home toolbox \
    && mkdir -p /data/home /workspace/media /usr/local/bin/tools/fonts \
    && chown -R 10001:10001 /data /workspace \
    && font=$(find /usr/share/fonts -name 'NotoSansCJK-Regular.ttc' -print -quit) \
    && test -n "$font" \
    && ln -s "$font" /usr/local/bin/tools/fonts/NotoSansCJKsc-Regular.ttc
COPY --from=build /out/hamster-toolbox /usr/local/bin/hamster-toolbox
COPY LICENSE release/GO-DEPENDENCIES.txt /usr/share/licenses/hamster-toolbox/
ENV HAMSTER_CONTAINER=1 HOME=/data/home XDG_CONFIG_HOME=/data/config \
    XDG_CACHE_HOME=/data/cache TMPDIR=/tmp TZ=Asia/Shanghai
USER 10001:10001
WORKDIR /workspace
EXPOSE 8790
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["hamster-toolbox", "-healthcheck", "-port", "8790"]
ENTRYPOINT ["hamster-toolbox"]
CMD ["-container", "-no-open", "-port", "8790", "-data", "/data"]

# Optional only: local-daemon Compose needs a CLI; SSH hosts run their own CLI.
# Keep these extra dependencies out of the default image.
FROM runtime AS docker-tools
USER root
RUN apk --timeout 60 add --no-cache docker-cli docker-cli-compose
USER 10001:10001

FROM runtime AS final
