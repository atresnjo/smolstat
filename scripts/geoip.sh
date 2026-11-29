#!/bin/sh
# Downloads DB-IP's free country database (CC BY 4.0) to data/. DB-IP
# publishes a new file every month.
#
# With GEOIP_CACHE set to a directory, the month's file is kept there and
# reused. The Docker build points it at a build cache, so a deploy downloads
# the database once a month and not every time. If the new month's file can't
# be fetched (DB-IP publishes it a little into the month), the build goes on
# with the one it has.
set -eu

month=$(date +%Y-%m)
out=data/dbip-country-lite.mmdb
mkdir -p data

fetch() {
  curl -fsSL "https://download.db-ip.com/free/dbip-country-lite-$month.mmdb.gz" | gunzip > "$1.part" &&
    [ -s "$1.part" ] &&
    mv "$1.part" "$1"
}

if [ -z "${GEOIP_CACHE:-}" ]; then
  fetch "$out"
  exit
fi

cached="$GEOIP_CACHE/dbip-country-lite-$month.mmdb"
if [ ! -s "$cached" ]; then
  if fetch "$cached"; then
    find "$GEOIP_CACHE" -name 'dbip-country-lite-*.mmdb' ! -name "$(basename "$cached")" -delete
    echo "geoip: downloaded $month"
  else
    rm -f "$cached.part"
    cached=$(ls "$GEOIP_CACHE"/dbip-country-lite-*.mmdb 2>/dev/null | tail -1)
    [ -n "$cached" ] || { echo "geoip: download failed and nothing is cached" >&2; exit 1; }
    echo "geoip: download failed, using $(basename "$cached")"
  fi
else
  echo "geoip: using the cached $month"
fi
cp "$cached" "$out"
