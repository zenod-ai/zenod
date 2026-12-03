#!/usr/bin/env bash
# E13-S4: recreate the TEST line server with a new HOSTED_LINES_PUBLIC_URL, keeping its image, volume, env and port.
# Usage: recreate_line_server.sh https://lines.zenod.dev   (rollback: ... http://vps3.taild81fbb.ts.net:18965)
set -euo pipefail
URL="$1"; C=zenod-hosted-lines-test
ENVF=$(mktemp); chmod 600 "$ENVF"; trap 'rm -f "$ENVF"' EXIT
docker inspect "$C" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -v '^HOSTED_LINES_PUBLIC_URL=' | grep -v '^$' > "$ENVF"
echo "HOSTED_LINES_PUBLIC_URL=$URL" >> "$ENVF"
IMG=$(docker inspect "$C" --format '{{.Config.Image}}')
docker rm -f "$C" >/dev/null
docker run -d --name "$C" --restart unless-stopped --memory 512m -p 100.86.141.63:18965:8080 \
  -v zenod-hosted-lines-test:/data --env-file "$ENVF" "$IMG" >/dev/null
echo "recreated $C on $IMG with $URL"
