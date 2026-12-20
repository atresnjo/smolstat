FROM oven/bun:1.5.0 AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# The GeoIP database changes once a month. It is kept in a build cache, so a
# build downloads it when a new month's file is due and not every time.
RUN --mount=type=cache,target=/var/cache/geoip GEOIP_CACHE=/var/cache/geoip bun run geoip
# Compiled ahead of time to machine code, for the platform this build runs
# on. Against the bytecode build with the JIT off, it ingests ~2.5x the
# events per core (~4,000/s), idles at a tenth of the CPU, and the image is
# smaller. The release image is linux/amd64 only.
RUN bun scripts/compile.ts --aot

FROM gcr.io/distroless/cc-debian12
COPY --from=build /app/dist/smolstat /smolstat
# IP to Country Lite by DB-IP (https://db-ip.com), CC BY 4.0
COPY --from=build /app/data/dbip-country-lite.mmdb /geoip.mmdb
ENV DATABASE_PATH=/data/smolstat.db GEOIP_PATH=/geoip.mmdb PORT=3000
# Return freed native memory to the OS at once, and size JSC's GC heuristics
# for a small container. They trim ~30 MB off memory after traffic bursts.
ENV MIMALLOC_PURGE_DELAY=0 BUN_JSC_forceRAMSize=134217728
# No JIT compilers: the server is machine code already. Turning them on
# (-e BUN_JSC_useJIT=1) measured the same throughput and settled memory.
ENV BUN_JSC_useJIT=0
VOLUME /data
EXPOSE 3000
ENTRYPOINT ["/smolstat"]
