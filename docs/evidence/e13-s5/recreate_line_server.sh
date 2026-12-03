#!/usr/bin/env bash
# E13-S5: recreate the TEST line server on a new image and set HOSTED_LINES_PAY_QUESTION, keeping its volume, port and
# its own env (the S4 script, plus the image and the setting). The new image's own env (GIT_SHA, PATH...) wins.
# Usage: recreate_line_server.sh ghcr.io/zenod-ai/phylax:sha-a88950b 1
# Back to the Stripe payment step: ... <same image> 0     Full rollback: ... ghcr.io/zenod-ai/phylax:sha-e1a545e 0
set -euo pipefail
IMG="$1"; Q="$2"; C=zenod-hosted-lines-test
docker pull -q "$IMG" >/dev/null
ENVF=$(mktemp); chmod 600 "$ENVF"; trap 'rm -f "$ENVF"' EXIT
IMGKEYS=$(docker image inspect "$IMG" --format '{{range .Config.Env}}{{println .}}{{end}}' | cut -d= -f1 | grep -v '^$' | paste -sd'|')
docker inspect "$C" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -v '^$' \
  | grep -Ev "^(${IMGKEYS})=" | grep -v '^HOSTED_LINES_PAY_QUESTION=' > "$ENVF"
[ "$Q" = 1 ] && echo "HOSTED_LINES_PAY_QUESTION=1" >> "$ENVF"
docker rm -f "$C" >/dev/null
docker run -d --name "$C" --restart unless-stopped --memory 512m -p 100.86.141.63:18965:8080 \
  -v zenod-hosted-lines-test:/data --env-file "$ENVF" "$IMG" >/dev/null
echo "recreated $C on $IMG, pay question $Q"
