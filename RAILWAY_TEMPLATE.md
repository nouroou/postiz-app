# Postiz Railway S3 template

This guide defines the project that should be tested before it is published as
a Railway marketplace template. It uses the Postiz fork in
[`XavTo/postiz-app`](https://github.com/XavTo/postiz-app), two small wrapper
images built from this repository, Railway PostgreSQL and Redis services, and a
private Railway Storage Bucket.

Railway buckets are private. Postiz uploads directly with authenticated S3 API
calls or browser multipart presigned URLs. It stores stable
`https://<media-proxy>/media/<key>` URLs. The public proxy responds with a
short-lived presigned redirect; object bytes travel from the bucket, not
through the proxy.

## Architecture

```mermaid
flowchart LR
  U[Browser / social platform] -->|HTTPS :5000| P[postiz]
  U -->|stable GET or HEAD| M[media-proxy]
  M -->|307 presigned redirect| B[(postiz-media bucket)]
  U -->|GET, HEAD or multipart PUT| B
  P --> DB[(postiz-db)]
  P --> R[(postiz-redis)]
  P --> T[temporal :7233]
  T --> TDB[(temporal-db)]
  T --> ES[(temporal-es)]
  UI[temporal-ui] --> T
```

Only `postiz` and `media-proxy` require public domains. Keep both databases,
Redis, Elasticsearch, Temporal, and the bucket private. Temporal UI has no
authentication in this stack and should remain private unless the operator
adds an authenticated access layer.

## Release images

The dedicated GitHub Actions workflow publishes immutable, Linux AMD64 images:

```text
ghcr.io/xavto/postiz-railway:<git-tag>
ghcr.io/xavto/postiz-media-proxy:<git-tag>
ghcr.io/xavto/postiz-temporal:<git-tag>
```

Use the same tested `railway-s3-*` tag for all three services. Do not use
`latest`. In GitHub, open the repository's **Packages** page for each package,
then **Package settings → Change package visibility → Public**. Railway cannot
pull a private GHCR image without registry credentials.

The versions below match this repository's current official Postiz Compose
configuration:

- Temporal: `temporalio/auto-setup:1.28.1`, wrapped by
  `ghcr.io/xavto/postiz-temporal:<git-tag>`
- Elasticsearch: `elasticsearch:7.17.27`
- Temporal UI: `temporalio/ui:2.34.0`
- Postiz PostgreSQL baseline: Railway PostgreSQL (upstream Compose uses
  `postgres:17-alpine`)
- Temporal PostgreSQL baseline: Railway PostgreSQL (upstream Compose uses
  `postgres:16`)
- Redis baseline: Railway Redis (upstream Compose uses `redis:7.2`)

## Resource summary

| Resource       | Type/image                                   | Internal port | Public?          | Healthcheck                | Persistent storage              |
| -------------- | -------------------------------------------- | ------------: | ---------------- | -------------------------- | ------------------------------- |
| `postiz`       | `ghcr.io/xavto/postiz-railway:<git-tag>`     |          5000 | Yes              | `/api/`                    | None for S3 mode                |
| `postiz-db`    | Railway PostgreSQL                           |          5432 | No               | `pg_isready` (managed)     | Railway-managed data volume     |
| `postiz-redis` | Railway Redis                                |          6379 | No               | `redis-cli ping` (managed) | Railway-managed data volume     |
| `postiz-media` | Railway Storage Bucket                       |      S3 HTTPS | No public domain | Credentialed S3 probe      | Bucket storage                  |
| `media-proxy`  | `ghcr.io/xavto/postiz-media-proxy:<git-tag>` |          8080 | Yes              | `/healthz`                 | None                            |
| `temporal-db`  | Railway PostgreSQL                           |          5432 | No               | `pg_isready` (managed)     | Railway-managed data volume     |
| `temporal-es`  | `elasticsearch:7.17.27`                      |          9200 | No               | `/_cluster/health`         | `/usr/share/elasticsearch/data` |
| `temporal`     | `ghcr.io/xavto/postiz-temporal:<git-tag>`    |          7233 | No               | CLI cluster-health probe   | None                            |
| `temporal-ui`  | `temporalio/ui:2.34.0`                       |          8080 | No by default    | `/`                        | None                            |

Railway healthchecks are HTTP paths. Database plugin checks are managed by
Railway. Temporal speaks gRPC, so do not assign an HTTP health path to port
7233; verify it with `temporal operator cluster health --address
temporal:7233` from a compatible one-off shell. Postiz's image performs a
bounded TCP readiness wait for PostgreSQL, Redis, and Temporal before starting
Nginx and PM2.

## 1. `postiz`

Create an image service from
`ghcr.io/xavto/postiz-railway:<git-tag>`. Configure public networking on
internal port `5000` and generate a Railway domain. Set the healthcheck path to
`/api/`. The combined image runs the backend on 3000, the frontend on 4200,
and Nginx on 5000.

Required variables:

```env
MAIN_URL=https://${{postiz.RAILWAY_PUBLIC_DOMAIN}}
FRONTEND_URL=https://${{postiz.RAILWAY_PUBLIC_DOMAIN}}
NEXT_PUBLIC_BACKEND_URL=https://${{postiz.RAILWAY_PUBLIC_DOMAIN}}/api
BACKEND_INTERNAL_URL=http://127.0.0.1:3000
PORT=3000

# Leave unset on Railway to create host-only authentication cookies.
# COOKIE_DOMAIN=

DATABASE_URL=${{postiz-db.DATABASE_URL}}
REDIS_URL=${{postiz-redis.REDIS_URL}}
TEMPORAL_ADDRESS=${{temporal.RAILWAY_PRIVATE_DOMAIN}}:7233
TEMPORAL_NAMESPACE=default

JWT_SECRET=${{secret(64)}}
IS_GENERAL=true
DISABLE_REGISTRATION=false

STORAGE_PROVIDER=s3
S3_ACCESS_KEY=${{postiz-media.ACCESS_KEY_ID}}
S3_SECRET_KEY=${{postiz-media.SECRET_ACCESS_KEY}}
S3_BUCKET=${{postiz-media.BUCKET}}
S3_REGION=${{postiz-media.REGION}}
S3_ENDPOINT=${{postiz-media.ENDPOINT}}
S3_BUCKET_URL=https://${{media-proxy.RAILWAY_PUBLIC_DOMAIN}}/media
S3_FORCE_PATH_STYLE=false
```

Current Railway buckets use virtual-hosted-style URLs, so
`S3_FORCE_PATH_STYLE=false`. If the bucket Credentials page explicitly says
the older bucket is path-style, set it to `true`. AWS S3 normally uses `false`;
MinIO commonly needs `true`.

Common optional variables:

```env
API_LIMIT=90
TEMPORAL_TLS=false
STARTUP_WAIT_ATTEMPTS=60
STARTUP_WAIT_INTERVAL_MS=2000
STARTUP_CONNECT_TIMEOUT_MS=3000
```

Set `DISABLE_IMAGE_COMPRESSION=true` or `DISABLE_X_ANALYTICS=true` only when
that behavior is wanted; omit them otherwise because Postiz treats any
non-empty value as enabled. Do not set `NOT_SECURED` in a production template.
OAuth/social provider credentials, email, Stripe, Sentry, short-link, OpenAI,
and generic OAuth variables remain optional and are documented in
`.env.example`. Set only the integrations in use. No volume is required in S3
mode; `/uploads` persistence is only required for `STORAGE_PROVIDER=local`.
Keep this service's S3 variables sealed where Railway supports it.

After creating the first administrator account, set
`DISABLE_REGISTRATION=true` and redeploy. Test login before closing the original
deployment.

## 2. `postiz-db`

Add a Railway PostgreSQL database. It is private and listens on 5432. Keep its
managed persistent volume and backups enabled. Do not create a public TCP
proxy. Postiz consumes only:

```env
DATABASE_URL=${{postiz-db.DATABASE_URL}}
```

Railway manages `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, and
the database healthcheck. Do not copy credentials into shared variables.
There are no template-specific optional variables for this managed service.

## 3. `postiz-redis`

Add a Railway Redis database. It is private and listens on 6379. Keep the
managed persistent volume; do not add a public TCP proxy. Postiz consumes:

```env
REDIS_URL=${{postiz-redis.REDIS_URL}}
```

The managed health command is equivalent to `redis-cli ping`.
There are no template-specific optional variables for this managed service.

## 4. `postiz-media`

Create a Railway **Storage Bucket**, not a volume. It has no public domain and
must remain private. Railway exposes these reference variables:
`ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`, `BUCKET`, `REGION`, and `ENDPOINT`.
`RAILWAY_BUCKET_NAME` is a display name and must not replace `BUCKET`.

Inject the same bucket references into both `postiz` and `media-proxy`.
Current bucket credentials report virtual URL style. Older credentials may
report path style; the two services' `S3_FORCE_PATH_STYLE` values must match.
The bucket itself has no optional application variables or volume mount.

### Required browser CORS

Browser multipart uploads send presigned `PUT` requests directly to the bucket
and need the returned `ETag`. This repository deliberately does not mutate
bucket-wide CORS policy at application startup because provider support and
administrative APIs vary. Applying and validating CORS is a remaining template
setup step.

Configure the bucket's CORS control with the equivalent of:

```json
[
  {
    "AllowedOrigins": ["https://YOUR-POSTIZ-DOMAIN"],
    "AllowedMethods": ["GET", "HEAD", "PUT"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

Use the exact Railway or custom Postiz origin, with no trailing slash. Do not
use `*` for production origins. If the bucket UI does not expose CORS, use its
documented S3-compatible CORS API or contact Railway support; do not publish
the template until an OPTIONS preflight and a real multipart upload succeed.
Changing the Postiz custom domain requires updating this allowlist.

## 5. `media-proxy`

Create an image service from
`ghcr.io/xavto/postiz-media-proxy:<git-tag>`. Generate a public domain for
internal port 8080 and use `/healthz` as its healthcheck. It needs no volume.

Required variables:

```env
PORT=8080
S3_ENDPOINT=${{postiz-media.ENDPOINT}}
S3_REGION=${{postiz-media.REGION}}
S3_BUCKET=${{postiz-media.BUCKET}}
S3_ACCESS_KEY=${{postiz-media.ACCESS_KEY_ID}}
S3_SECRET_KEY=${{postiz-media.SECRET_ACCESS_KEY}}
S3_FORCE_PATH_STYLE=false
PRESIGNED_URL_EXPIRATION_SECONDS=3600
```

`PRESIGNED_URL_EXPIRATION_SECONDS` accepts 60 through 86400 seconds. One hour is
a reasonable default and is the only optional setting once the required S3
credentials and addressing variables are present. The service supports only
`GET /media/<key>`,
`HEAD /media/<key>`, and `GET /healthz`. It signs `GetObject` for GET and
`HeadObject` for HEAD, then returns a method-preserving 307. It never streams,
lists, uploads, or deletes objects.

This endpoint is intentionally public because social platforms must fetch
stored media later. Anyone who knows an object URL can request a temporary
redirect; object keys are random but this is not per-user authorization.

## 6. `temporal-db`

Add a second Railway PostgreSQL database. It is private on port 5432 and must
not share Postiz's database or volume. Keep its managed persistent volume and
do not add a public TCP proxy.

Temporal uses these references:

```env
POSTGRES_SEEDS=${{temporal-db.PGHOST}}
DB_PORT=${{temporal-db.PGPORT}}
POSTGRES_USER=${{temporal-db.PGUSER}}
POSTGRES_PWD=${{temporal-db.PGPASSWORD}}
```

The Temporal auto-setup image creates and migrates its `temporal` and
`temporal_visibility` databases using this PostgreSQL server.
There are no template-specific optional variables for this managed service.

## 7. `temporal-es`

Create a private image service from `elasticsearch:7.17.27`, internal port 9200. Add a persistent Railway volume mounted at
`/usr/share/elasticsearch/data`. Do not assign a public domain.

Required variables:

```env
discovery.type=single-node
xpack.security.enabled=false
ES_JAVA_OPTS=-Xms256m -Xmx256m
cluster.routing.allocation.disk.threshold_enabled=true
cluster.routing.allocation.disk.watermark.low=512mb
cluster.routing.allocation.disk.watermark.high=256mb
cluster.routing.allocation.disk.watermark.flood_stage=128mb
```

Use `/_cluster/health` on port 9200 if configuring an HTTP healthcheck.
Increase the Java heap for real workload size while keeping Xms and Xmx equal.
Because security is disabled, private networking is mandatory.
The heap and disk watermarks are the tuning variables; no other optional
template variables are required.

## 8. `temporal`

Create a private image service from
`ghcr.io/xavto/postiz-temporal:<git-tag>`, internal gRPC port 7233. Do not
assign a public domain or volume.

Required variables:

```env
DB=postgres12
DB_PORT=${{temporal-db.PGPORT}}
POSTGRES_USER=${{temporal-db.PGUSER}}
POSTGRES_PWD=${{temporal-db.PGPASSWORD}}
POSTGRES_SEEDS=${{temporal-db.PGHOST}}

DYNAMIC_CONFIG_FILE_PATH=config/dynamicconfig/development-sql.yaml
ENABLE_ES=true
ES_SEEDS=${{temporal-es.RAILWAY_PRIVATE_DOMAIN}}
ES_PORT=9200
ES_VERSION=v7
TEMPORAL_NAMESPACE=default
```

The wrapper embeds the official Postiz dynamic file at
`/etc/temporal/config/dynamicconfig/development-sql.yaml` and inherits the
upstream auto-setup entrypoint and command. Railway has no Compose
`depends_on`; Temporal auto-setup handles its database/search initialization,
while Postiz independently waits for port 7233. Temporal Admin Tools is not a
permanent runtime service. No additional optional Temporal variables are
required by the template.

## 9. `temporal-ui`

Create an image service from `temporalio/ui:2.34.0`, internal port 8080, with:

```env
TEMPORAL_ADDRESS=${{temporal.RAILWAY_PRIVATE_DOMAIN}}:7233
TEMPORAL_CORS_ORIGINS=https://${{postiz.RAILWAY_PUBLIC_DOMAIN}}
```

It needs no volume. Keep it private by default because this configuration does
not add authentication. If operators require browser access, place it behind a
separately authenticated gateway or Railway-supported access control before
assigning a public domain. `/` is its HTTP health path.
No additional optional UI variables are required by the private template.

## Deployment order and validation

Railway may start services in any order. Create all references before deploying
and allow the Postiz startup wait to retry. A first deployment should converge
without manually restarting Postiz after Temporal becomes reachable.

Complete every check before publishing the template or tagging a release:

- Confirm `postiz-db`, `postiz-redis`, `temporal-db`, and the
  `/usr/share/elasticsearch/data` volume retain data after service restarts.
- Confirm Elasticsearch `/_cluster/health` is yellow or green and Temporal's
  cluster-health command succeeds.
- Confirm the Postiz `/api/` and media-proxy `/healthz` checks are healthy.
- Create the first Postiz account, sign out/in, then lock registration and
  confirm new registration is refused.
- Upload a small JPEG or PNG and confirm the saved media URL starts with
  `https://<media-proxy-domain>/media/`.
- Upload an MP4 large enough to exercise multipart upload. In browser developer
  tools, verify create, part signing, direct bucket PUTs, part listing,
  completion, and the final media save all succeed. Confirm each PUT response
  exposes `ETag`.
- Send `curl -iL
https://<media-proxy-domain>/media/<uploaded-key>` and confirm the first
  response is 307 and the final GET is 200.
- Send `curl -I
https://<media-proxy-domain>/media/<uploaded-key>` and confirm the response is
  307 to a signed HEAD URL; then follow it with `curl -IL`.
- Create a scheduled post and confirm its Temporal workflow appears and the
  post runs at the requested time.
- Restart Postiz, Temporal, Redis, both PostgreSQL services, and Elasticsearch
  one at a time. Confirm media, accounts, schedules, and Temporal visibility
  remain intact.
- Redeploy Postiz while Temporal is restarting and confirm the readiness wait
  recovers without a manual Postiz restart.
- Confirm no database, Redis, Elasticsearch, Temporal, or bucket public
  networking exists.
- Inspect logs and the browser bundle for credentials. S3 secrets must appear
  only in sealed service variables, never in logs or client JavaScript.

## Custom domains

When replacing the Railway Postiz domain, update `MAIN_URL`, `FRONTEND_URL`,
`NEXT_PUBLIC_BACKEND_URL`, OAuth callback URLs, and bucket CORS, then rebuild
and redeploy Postiz because `NEXT_PUBLIC_*` values are used by the frontend.
Changing only the media-proxy domain requires updating `S3_BUCKET_URL`; old
stored media rows retain their old stable host, so keep the old proxy domain
working or migrate those database URLs deliberately.

## Known limitations and security notes

- The fork supports local storage, Cloudflare R2, AWS S3, Railway buckets,
  MinIO, and compatible providers, but provider-specific multipart and CORS
  behavior must be tested.
- Browser multipart supports the media types enforced by Postiz's uploader
  (images and MP4 in the current S3 multipart route) and requires manual bucket
  CORS. A server-side prefix inspection deletes completed objects whose bytes
  do not match the declared extension.
- Multipart upload authorization is tied to an authenticated Postiz session,
  but bucket presigned part URLs remain valid until their one-hour expiry.
- The media proxy creates stable public links, not private per-user downloads.
- Railway's bucket has no public-bucket mode; do not attempt `public-read` ACLs.
- The startup wait checks TCP readiness, not full schema or Temporal namespace
  readiness. Existing Postiz migrations and Temporal auto-setup still own
  application-level initialization.
- This stack does not include automated bucket backups, malware scanning, CDN
  caching, or object lifecycle configuration.

## Source and AGPL disclosure

Postiz is licensed under AGPL-3.0. A hosted modified version must provide users
the corresponding source, including this fork's S3 changes. Keep a visible link
to `https://github.com/XavTo/postiz-app` and the exact deployed tag/commit in
the template description and release notes. Preserve upstream notices and make
the three GHCR images' OCI source labels resolve to this public repository.

## Creating the next release

Only after local validation, a clean review, and a Railway staging deployment
pass, create a new immutable tag on the reviewed commit:

```bash
git status
git show --stat --oneline HEAD
git tag -a railway-s3-2026.07.2 -m "Postiz Railway S3 template 2026.07.2"
git push origin railway-s3-2026.07.2
```

Never move or recreate an existing tag. The tag push triggers
`build-railway-images.yml`; make all three resulting GHCR packages public, then
pin those exact tag image names in the marketplace template.

Railway behavior and variable names in this guide were checked against the
official [Storage Buckets](https://docs.railway.com/storage-buckets),
[Uploading & Serving Files](https://docs.railway.com/storage-buckets/uploading-serving),
and [Variables](https://docs.railway.com/variables) documentation.
