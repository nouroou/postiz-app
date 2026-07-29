# Postiz Railway media proxy

This service turns stable public `GET /media/<key>` and `HEAD /media/<key>`
URLs into method-preserving `307` redirects to short-lived presigned URLs for a
private S3-compatible bucket. It never streams objects and exposes no listing,
upload, delete, or administrative endpoint.

Configure all variables shown in `RAILWAY_TEMPLATE.md`. `S3_ENDPOINT` must be
the provider's API endpoint, not a public object URL. `/healthz` is the Railway
healthcheck.
