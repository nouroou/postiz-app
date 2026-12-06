FROM ghcr.io/xavto/postiz-railway:railway-s3-2026.07.2-rc.2@sha256:6b9f12e4c62d2415fd016a68d345d8b8e84c279172f313a57e5513a396d903e9

COPY patch-personal-linkedin.cjs /tmp/patch-personal-linkedin.cjs
RUN node /tmp/patch-personal-linkedin.cjs /app && rm /tmp/patch-personal-linkedin.cjs
