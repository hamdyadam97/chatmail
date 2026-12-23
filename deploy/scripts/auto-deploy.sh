#!/usr/bin/env bash
# Deploy by itself when main moves on GitHub (correspondence-autodeploy.timer,
# every 2 minutes). Turned on once, by hand:
#   echo 'DOMAIN=mail.example.org' | sudo tee /etc/correspondence/autodeploy.env
#   sudo systemctl enable --now correspondence-autodeploy.timer
# Off again: sudo systemctl disable --now correspondence-autodeploy.timer
#
# Pull-based: the server fetches the public repository; no key of the server
# is stored on GitHub. Only a fast-forward is deployed; a server with local
# edits or a diverged history is left alone (and says so in the journal).
# A commit whose deploy failed is not retried; the next commit is.
#   journalctl -u correspondence-autodeploy -n 80
set -euo pipefail

: "${DOMAIN:?set DOMAIN in /etc/correspondence/autodeploy.env}"
APP=/opt/correspondence
BRANCH="${AUTODEPLOY_BRANCH:-main}"
STATE=/var/lib/correspondence
LOCK=/run/lock/correspondence-deploy.lock
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
mkdir -p "$STATE"

# One deploy at a time: a manual deploy.sh waits on the same lock.
exec 9>"$LOCK"
flock -n 9 || exit 0

cd "$APP"
git fetch -q origin "$BRANCH"
target=$(git rev-parse "origin/$BRANCH")
head=$(git rev-parse HEAD)
deployed=$(cat "$STATE/deployed-commit" 2>/dev/null || true)
failed=$(cat "$STATE/failed-commit" 2>/dev/null || true)

# First run after turning it on: what is checked out counts as deployed.
if [ -z "$deployed" ] && [ "$head" = "$target" ]; then
    echo "$head" > "$STATE/deployed-commit"
    exit 0
fi
[ "$target" = "$deployed" ] && exit 0
[ "$target" = "$failed" ] && exit 0

if ! git diff --quiet || ! git diff --cached --quiet; then
    echo "local changes in $APP - not deploying ${target:0:7} (git status to see them)"
    exit 1
fi
if ! git merge-base --is-ancestor HEAD "$target"; then
    echo "HEAD ${head:0:7} is not an ancestor of origin/$BRANCH ${target:0:7} - not deploying"
    exit 1
fi

echo "== deploying ${head:0:7} -> ${target:0:7}"
git log --oneline -20 "$head..$target"
git merge -q --ff-only "$target"
if CORR_DEPLOY_LOCK=1 DOMAIN="$DOMAIN" bash "$APP/deploy/scripts/deploy.sh"; then
    echo "$target" > "$STATE/deployed-commit"
    rm -f "$STATE/failed-commit"
    echo "== deployed ${target:0:7}"
else
    echo "$target" > "$STATE/failed-commit"
    echo "== DEPLOY FAILED at ${target:0:7} - it will not be retried; push a fix (or run deploy.sh by hand)"
    exit 1
fi
