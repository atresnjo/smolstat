FROM oven/bun:1.4.4 AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# The GeoIP database changes once a month. It is kept in a build cache, so a
# build downloads it when a new month's file is due and not every time.
RUN --mount=type=cache,target=/var/cache/geoip GEOIP_CACHE=/var/cache/geoip bun run geoip
RUN bun run build

FROM gcr.io/distroless/cc-debian12
COPY --from=build /app/dist/smolstat /smolstat
# IP to Country Lite by DB-IP (https://db-ip.com), CC BY 4.0
COPY --from=build /app/data/dbip-country-lite.mmdb /geoip.mmdb
ENV DATABASE_PATH=/data/smolstat.db GEOIP_PATH=/geoip.mmdb PORT=3000
# Return freed native memory to the OS at once, and size JSC's GC heuristics
# for a small container. They trim ~30 MB off memory after traffic bursts.
ENV MIMALLOC_PURGE_DELAY=0 BUN_JSC_forceRAMSize=134217728
# Run JavaScript in the interpreter, without the JIT compilers. Compiled code
# and its profiling data were most of this process: ~45 MB under steady
# traffic against ~15 MB without. The dashboard is nearly as fast either way,
# since SQLite does that work; ingest uses about 40% more CPU per event and
# tops out near 2,000 events/s on one core rather than 4,500. For that much
# traffic, run with -e BUN_JSC_useJIT=1.
ENV BUN_JSC_useJIT=0
VOLUME /data
EXPOSE 3000
ENTRYPOINT ["/smolstat"]
