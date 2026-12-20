#!/usr/bin/env bash
# CI only. Same official Node index used by verified build 49894606120.
set -euo pipefail
digest=sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
for registry in docker.io mirror.gcr.io; do
  ref="$registry/library/node@$digest"
  if docker pull --platform linux/amd64 "$ref"; then
    test "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$ref")" = linux/amd64
    docker tag "$ref" node:24-bookworm-slim
    test "$(docker image inspect --format '{{.Id}}' "$ref")" = "$(docker image inspect --format '{{.Id}}' node:24-bookworm-slim)"
    exit 0
  fi
done
echo 'Pinned Node image unavailable' >&2
exit 1
