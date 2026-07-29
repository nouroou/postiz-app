#!/bin/sh
set -eu

node /app/var/docker/wait-for-services.mjs
nginx
exec pnpm run pm2
