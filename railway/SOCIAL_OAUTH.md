# Social OAuth for the Railway build

This branch is based on `763ba339ac8acb45a63d0a06e183890842f4fa7c`, the source revision of Railway image `railway-s3-2026.07.2-rc.2`. `Dockerfile.dev` builds the source with both fixes. The [LinkedIn-only image overlay](patches/linkedin-personal/) is also retained for that exact base image.

- **X.** Set `X_CLIENT_ID` and `X_CLIENT_SECRET` for a confidential web app. Register `<FRONTEND_URL>/integrations/social/x` as its callback. If `X_URL` is configured, use that origin for the callback instead. Existing OAuth 1.0a tokens continue to use their original `X_API_KEY` and `X_API_SECRET`.
- **LinkedIn Personal.** Enable OpenID Connect and Share on LinkedIn. Register `<FRONTEND_URL>/integrations/social/linkedin` and set `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET`. LinkedIn Page uses its existing organization scopes.

Run the local regression suite with the pinned workspace dependencies installed.

```sh
pnpm install --frozen-lockfile
node --test railway/tests/social-oauth.test.cjs
```

The suite uses fixture credentials and mocked provider responses. To include the concurrent rotation test, create a disposable PostgreSQL database named `postiz_oauth_test` on `127.0.0.1`, apply the workspace Prisma schema, and pass the same database URL as `POSTIZ_OAUTH_TEST_DATABASE_URL`.
