const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const root = resolve(__dirname, '../..');
const library = 'libraries/nestjs-libraries/src';
const xProvider = `${library}/integrations/social/x.provider.ts`;
const abstract = '@gitroom/nestjs-libraries/integrations/social.abstract';
const refreshService = `${library}/integrations/refresh.integration.service.ts`;
const integrationRepository = `${library}/database/prisma/integrations/integration.repository.ts`;
const integrationService = `${library}/database/prisma/integrations/integration.service.ts`;
const dashboard = 'apps/backend/src/api/routes/integrations.controller.ts';
const linkedin = `${library}/integrations/social/linkedin.provider.ts`;
const linkedinPage = `${library}/integrations/social/linkedin.page.provider.ts`;
const callback = 'https://scheduler.example.test/integrations/social/x';
const decorator = () => () => {};
const credentials = {
  FRONTEND_URL: 'https://scheduler.example.test',
  X_CLIENT_ID: 'fixture-client',
  X_CLIENT_SECRET: 'fixture-secret',
};

class RefreshToken extends Error {}
class RefreshTokenRevoked extends Error {}
class BadBody extends Error {
  constructor(_provider, _detail, _body, message) {
    super(message);
  }
}

function load(file, dependencies = {}, globals = {}) {
  const input = readFileSync(resolve(root, file), 'utf8');
  const { outputText, diagnostics } = ts.transpileModule(input, {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      experimentalDecorators: true,
      esModuleInterop: true,
    },
  });
  assert.deepEqual(diagnostics, []);
  const module = { exports: {} };
  runInNewContext(
    outputText,
    {
      module,
      exports: module.exports,
      URL,
      URLSearchParams,
      Buffer,
      AbortSignal,
      process: { env: credentials },
      require(id) {
        if (id === 'crypto') return require('node:crypto');
        return dependencies[id] ?? {};
      },
      ...globals,
    },
    { filename: file, timeout: 3000 }
  );
  return module.exports;
}

function provider({ env = credentials, fetch, TwitterApi = class {} } = {}) {
  const { XProvider } = load(
    xProvider,
    {
      'twitter-api-v2': { TwitterApi },
      [abstract]: {
        SocialAbstract: class {
          fetch(...args) {
            return fetch(...args);
          }
          runInConcurrent(call) {
            return call();
          }
          assetBoolean(value) {
            return !!value;
          }
          checkScopes(required, actual) {
            assert.ok(
              required.every((scope) => actual.split(' ').includes(scope))
            );
          }
        },
        RefreshToken,
        RefreshTokenRevoked,
        BadBody,
      },
      '@gitroom/helpers/decorators/plug.decorator': { Plug: decorator },
      '@gitroom/helpers/decorators/post.plug': { PostPlug: decorator },
      '@gitroom/nestjs-libraries/chat/rules.description.decorator': {
        Rules: decorator,
      },
      '@gitroom/helpers/utils/has.extension': {
        hasExtension: (name, suffix) => name.endsWith(suffix),
      },
      '@gitroom/helpers/utils/read.or.fetch': {
        readOrFetch: async () => Buffer.from('fixture-media'),
      },
      'mime-types': {
        lookup: (name) => (name.endsWith('.mp4') ? 'video/mp4' : 'image/png'),
      },
      sharp: () => ({
        resize() {
          return this;
        },
        jpeg() {
          return this;
        },
        toBuffer: async () => Buffer.from('fixture-jpeg'),
      }),
    },
    { process: { env }, fetch }
  );
  return new XProvider();
}

test('X authorization binds fresh state and an S256 challenge to the registered callback', async () => {
  const x = provider();
  const first = await x.generateAuthUrl();
  const second = await x.generateAuthUrl();
  const url = new URL(first.url);
  assert.equal(url.origin + url.pathname, 'https://x.com/i/oauth2/authorize');
  assert.equal(url.searchParams.get('redirect_uri'), callback);
  assert.equal(url.searchParams.get('client_id'), credentials.X_CLIENT_ID);
  assert.equal(url.searchParams.get('state'), first.state);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(
    url.searchParams.get('code_challenge'),
    createHash('sha256').update(first.codeVerifier).digest('base64url')
  );
  assert.notEqual(first.state, second.state);
  assert.notEqual(first.codeVerifier, second.codeVerifier);
  assert.ok(!first.url.includes(credentials.X_CLIENT_SECRET));
});

test('refresh reuses a newer token from the same channel without calling X', async () => {
  const { RefreshIntegrationService } = load(refreshService, {
    '@nestjs/common': {
      Injectable: decorator,
      Inject: decorator,
      forwardRef: (value) => value,
    },
    [abstract]: { RefreshTokenRevoked },
  });
  const snapshot = {
    id: 'channel',
    providerIdentifier: 'x',
    organizationId: 'team',
    token: 'oauth2:old',
    refreshToken: 'old-refresh',
  };
  const tokens = { accessToken: 'oauth2:new', refreshToken: 'new-refresh' };
  const provider = {
    rotatesRefreshToken: () => true,
    refreshToken: assert.fail,
  };
  const repository = {
    refreshRotatingTokens: async (input) => {
      assert.equal(input, snapshot);
      return { tokens };
    },
  };
  const service = new RefreshIntegrationService(
    { getSocialIntegration: () => provider },
    {},
    {},
    repository
  );
  assert.equal(await service.refresh(snapshot), tokens);
});

test('X exchanges a PKCE grant and rotates refresh credentials twice', async () => {
  const requests = [];
  class TwitterApi {
    constructor(token) {
      assert.equal(token, 'user-token-1');
      this.v2 = {
        me: async () => ({
          data: { id: 'person', username: 'fixture', name: 'Fixture Person' },
        }),
      };
    }
  }
  const x = provider({
    TwitterApi,
    fetch: async (url, request) => {
      assert.equal(url, 'https://api.x.com/2/oauth2/token');
      assert.equal(
        request.headers.Authorization,
        'Basic ' +
          Buffer.from('fixture-client:fixture-secret').toString('base64')
      );
      const params = Object.fromEntries(request.body);
      requests.push(params);
      return {
        ok: true,
        json: async () => ({
          access_token: `user-token-${requests.length}`,
          refresh_token: `refresh-${requests.length}`,
          expires_in: 7200,
        }),
      };
    },
  });
  const authenticated = await x.authenticate({
    code: 'fixture-code',
    codeVerifier: 'fixture-verifier',
  });
  assert.equal(authenticated.id, 'person');
  assert.equal(authenticated.accessToken, 'oauth2:user-token-1');
  const first = await x.refreshToken(authenticated.refreshToken);
  const second = await x.refreshToken(first.refreshToken);
  assert.equal(second.accessToken, 'oauth2:user-token-3');
  assert.equal(second.refreshToken, 'refresh-3');
  assert.equal(second.expiresIn, 7200);
  assert.deepEqual(requests, [
    {
      grant_type: 'authorization_code',
      code: 'fixture-code',
      code_verifier: 'fixture-verifier',
      redirect_uri: callback,
    },
    { grant_type: 'refresh_token', refresh_token: 'refresh-1' },
    { grant_type: 'refresh_token', refresh_token: 'refresh-2' },
  ]);
});

test('only a definitive invalid grant requires reconnect and token errors are redacted', async () => {
  const revoked = provider({
    fetch: async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        error: 'invalid_grant',
        error_description: 'fixture-private-value',
      }),
    }),
  });
  await assert.rejects(
    revoked.refreshToken('fixture-private-value'),
    (error) => {
      assert.ok(error instanceof RefreshTokenRevoked);
      assert.doesNotMatch(error.message, /fixture-private-value/);
      return true;
    }
  );
  const temporary = provider({
    fetch: async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: 'fixture-private-value' }),
    }),
  });
  await assert.rejects(
    temporary.refreshToken('fixture-private-value'),
    (error) => {
      assert.ok(!(error instanceof RefreshTokenRevoked));
      assert.equal(
        error.message,
        'X rejected the OAuth token request (HTTP 503)'
      );
      return true;
    }
  );
  const incomplete = provider({
    fetch: async () => ({
      ok: true,
      json: async () => ({ access_token: 'fixture-private-value' }),
    }),
  });
  await assert.rejects(incomplete.refreshToken('fixture-private-value'), {
    message: 'X did not return usable access and refresh tokens',
  });
});

test('X uses bearer authorization for text, a media reply, and a mention lookup', async () => {
  const payloads = [];
  class TwitterApi {
    constructor(token) {
      assert.equal(token, 'fixture-user-token');
      this.v2 = {
        async uploadMedia(data, options) {
          assert.equal(data.toString(), 'fixture-media');
          assert.equal(options.media_type, 'video/mp4');
          assert.equal(options.media_category, 'tweet_video');
          return 'uploaded-media';
        },
        async userByUsername(query) {
          assert.equal(query, 'fixture');
          return { data: { username: 'fixture', name: 'Fixture Person' } };
        },
      };
    }
  }
  const x = provider({
    TwitterApi,
    fetch: async (url, request) => {
      assert.equal(url, 'https://api.x.com/2/tweets');
      assert.equal(request.headers.Authorization, 'Bearer fixture-user-token');
      payloads.push(JSON.parse(request.body));
      return { json: async () => ({ data: { id: String(payloads.length) } }) };
    },
  });
  const token = 'oauth2:fixture-user-token';
  const channel = { profile: 'fixture' };
  const first = await x.post(
    'person',
    token,
    [{ id: 'post', message: 'Hello' }],
    channel
  );
  const second = await x.comment(
    'person',
    first[0].postId,
    undefined,
    token,
    [{ id: 'reply', message: 'Reply', media: [{ path: 'video.mp4' }] }],
    channel
  );
  assert.equal(second[0].postId, '2');
  assert.equal(payloads[0].text, 'Hello');
  assert.deepEqual(payloads[1].reply, { in_reply_to_tweet_id: '1' });
  assert.deepEqual(payloads[1].media, { media_ids: ['uploaded-media'] });
  assert.equal((await x.mention(token, { query: 'fixture' }))[0].id, 'fixture');
});

test('X publishes four photos as separate tweet images', async () => {
  let uploads = 0;
  class TwitterApi {
    v2 = {
      async uploadMedia(data, options) {
        assert.equal(data.toString(), 'fixture-jpeg');
        assert.equal(options.media_type, 'image/jpeg');
        assert.equal(options.media_category, 'tweet_image');
        return `photo-${++uploads}`;
      },
    };
  }
  const x = provider({
    TwitterApi,
    fetch: async (_url, request) => {
      assert.deepEqual(JSON.parse(request.body).media.media_ids, [
        'photo-1',
        'photo-2',
        'photo-3',
        'photo-4',
      ]);
      return { json: async () => ({ data: { id: 'photo-post' } }) };
    },
  });
  const media = Array.from({ length: 4 }, (_, index) => ({
    path: `photo-${index}.png`,
  }));
  const result = await x.post(
    'person',
    'oauth2:fixture',
    [{ id: 'post', message: 'Photos', media }],
    { profile: 'fixture' }
  );
  assert.equal(result[0].postId, 'photo-post');
});

test('X automation retries once when the bearer is rejected', async () => {
  const tokens = [];
  class TwitterApi {
    constructor(token) {
      this.v2 = {
        retweet: async () => {
          tokens.push(token);
          throw Object.assign(new Error('fixture-private-value'), {
            code: 401,
          });
        },
      };
    }
  }
  const x = provider({ TwitterApi });
  const { RefreshIntegrationService } = load(refreshService, {
    '@nestjs/common': {
      Injectable: decorator,
      Inject: decorator,
      forwardRef: (value) => value,
    },
    [abstract]: { RefreshToken, RefreshTokenRevoked, BadBody },
  });
  const channel = {
    id: 'channel',
    providerIdentifier: 'x',
    internalId: 'user',
    token: 'oauth2:old',
  };
  const repository = {
    refreshRotatingTokens: async () => ({
      tokens: { accessToken: 'oauth2:new', refreshToken: 'new-refresh' },
    }),
  };
  const service = new RefreshIntegrationService(
    { getSocialIntegration: () => x },
    {},
    {},
    repository
  );
  await assert.rejects(
    service.runWithRotatingToken(channel, (current) =>
      x.repostPostUsers(current, channel, 'post', {})
    ),
    {
      message: 'Channel authorization failed after one token refresh',
    }
  );
  assert.deepEqual(tokens, ['old', 'new']);
});

test('existing OAuth 1.0a channels retain their signed requests and callback exchange', async () => {
  const env = {
    FRONTEND_URL: credentials.FRONTEND_URL,
    X_API_KEY: 'legacy-key',
    X_API_SECRET: 'legacy-secret',
  };
  class TwitterApi {
    constructor(options) {
      assert.equal(options.appKey, 'legacy-key');
      this.options = options;
    }
    async generateAuthLink(url) {
      assert.equal(url, callback);
      return {
        url: 'https://x.com/oauth/authenticate',
        oauth_token: 'request',
        oauth_token_secret: 'secret',
      };
    }
    async login(code) {
      assert.equal(code, 'legacy-verifier');
      assert.equal(this.options.accessToken, 'request');
      return {
        accessToken: 'legacy-user',
        accessSecret: 'legacy-user-secret',
        client: {
          v2: {
            me: async () => ({
              data: { id: 'person', username: 'fixture', name: 'Fixture' },
            }),
          },
        },
      };
    }
  }
  const x = provider({
    env,
    TwitterApi,
    fetch: async (_url, request) => {
      assert.match(
        request.headers.Authorization,
        /^OAuth .*oauth_token="legacy-user"/
      );
      return { json: async () => ({ data: { id: 'legacy-post' } }) };
    },
  });
  const authUrl = await x.generateAuthUrl();
  assert.equal(authUrl.state, 'request');
  const tokens = await x.authenticate({
    code: 'legacy-verifier',
    codeVerifier: authUrl.codeVerifier,
  });
  assert.equal(x.rotatesRefreshToken(tokens.accessToken), false);
  const result = await x.post(
    'person',
    tokens.accessToken,
    [{ id: 'p', message: 'Legacy' }],
    { profile: 'fixture' }
  );
  assert.equal(result[0].postId, 'legacy-post');
});

function methodBody(file, name) {
  const ast = ts.createSourceFile(
    file,
    readFileSync(resolve(root, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  return ast.statements
    .find(ts.isClassDeclaration)
    .members.find((member) => member.name?.getText(ast) === name)
    .body.getText(ast);
}

test('the refresh command sends expired rotating tokens through the guarded refresh service', async () => {
  const refresh = runInNewContext(
    ts.transpile(
      `(async function () ${methodBody(integrationService, 'refreshTokens')})`
    )
  );
  const expired = {
    providerIdentifier: 'x',
    token: 'oauth2:stale',
    tokenExpiration: new Date(0),
  };
  const current = {
    ...expired,
    token: 'oauth2:fresh',
    tokenExpiration: new Date(Date.now() + 7200000),
  };
  const calls = [];
  await refresh.call({
    _integrationRepository: {
      needsToBeRefreshed: async () => [expired, current],
    },
    _integrationManager: {
      getSocialIntegration: () => ({ rotatesRefreshToken: () => true }),
    },
    _refreshIntegrationService: { refresh: async (item) => calls.push(item) },
    refreshToken: assert.fail,
  });
  assert.deepEqual(calls, [expired]);
});

test('the dashboard refreshes once when a mention stays unauthorized', async () => {
  const globals = { RefreshToken };
  const endpoint = runInNewContext(
    `(async function (org, body) ${methodBody(
      dashboard,
      'functionIntegration'
    )})`,
    globals
  );
  const run = runInNewContext(
    `(async function (org, body, retried) ${methodBody(
      dashboard,
      'runIntegrationFunction'
    )})`,
    globals
  );
  const channel = { providerIdentifier: 'x', token: 'oauth2:old' };
  const usedTokens = [];
  let refreshes = 0;
  const context = {
    runIntegrationFunction: run,
    _integrationService: { getIntegrationById: async () => ({ ...channel }) },
    _integrationManager: {
      getSocialIntegration: () => ({
        rotatesRefreshToken: () => true,
        mention: async (token) => {
          usedTokens.push(token);
          throw new RefreshToken();
        },
      }),
    },
    _refreshIntegrationService: {
      refresh: async () => {
        refreshes++;
        channel.token = 'oauth2:new';
        return { accessToken: channel.token };
      },
    },
  };
  assert.equal(
    await endpoint.call(
      context,
      { id: 'team' },
      { id: 'channel', name: 'mention' }
    ),
    false
  );
  assert.deepEqual(usedTokens, ['oauth2:old', 'oauth2:new']);
  assert.equal(refreshes, 1);
});

test('X callback preserves paired OAuth 2.0 and OAuth 1.0a parameters', () => {
  const file = 'apps/frontend/src/components/launches/continue.integration.tsx';
  const ast = ts.createSourceFile(
    file,
    readFileSync(resolve(root, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  let branch;
  function visit(node) {
    if (
      ts.isIfStatement(node) &&
      node.expression.getText(ast) === "provider === 'x'"
    )
      branch = node.thenStatement.getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(branch);
  const parse = runInNewContext(`(searchParams => ${branch})`);
  assert.equal(
    parse({ state: 'new-state', code: 'new-code' }).code,
    'new-code'
  );
  assert.equal(
    parse({ state: 'new-state', code: 'new-code' }).state,
    'new-state'
  );
  assert.equal(
    parse({ oauth_token: 'old-state', oauth_verifier: 'old-code' }).code,
    'old-code'
  );
  assert.equal(
    parse({ oauth_token: 'old-state', oauth_verifier: 'old-code' }).state,
    'old-state'
  );
  assert.equal(
    parse({ state: 'new-state', oauth_verifier: 'old-code' }).code,
    ''
  );
});

test('LinkedIn personal consent and token refresh use OpenID while Page retains its scopes', async () => {
  const seen = [];
  const deps = {
    [abstract]: {
      SocialAbstract: class {
        checkScopes() {}
      },
    },
    '@gitroom/helpers/decorators/plug.decorator': { Plug: decorator },
    '@gitroom/helpers/decorators/post.plug': { PostPlug: decorator },
    '@gitroom/nestjs-libraries/chat/rules.description.decorator': {
      Rules: decorator,
    },
    '@gitroom/nestjs-libraries/services/make.is': {
      makeId: () => 'fixture-state',
    },
  };
  const { LinkedinProvider } = load(linkedin, deps, {
    fetch: async (url) => {
      seen.push(url);
      return {
        json: async () =>
          url.endsWith('/accessToken')
            ? {
                access_token: 'linkedin-user',
                refresh_token: 'linkedin-refresh',
                expires_in: 3600,
                scope: 'openid profile w_member_social',
              }
            : { sub: 'linkedin-id', name: 'Fixture Person' },
      };
    },
  });
  const personal = new LinkedinProvider();
  const auth = new URL((await personal.generateAuthUrl()).url);
  assert.equal(
    auth.searchParams.get('scope'),
    'openid profile w_member_social'
  );
  assert.equal(auth.searchParams.has('prompt'), false);
  assert.equal(
    (await personal.authenticate({ code: 'fixture', codeVerifier: 'fixture' }))
      .id,
    'linkedin-id'
  );
  assert.equal(
    (await personal.refreshToken('fixture')).accessToken,
    'linkedin-user'
  );
  assert.deepEqual(seen, [
    'https://www.linkedin.com/oauth/v2/accessToken',
    'https://api.linkedin.com/v2/userinfo',
    'https://www.linkedin.com/oauth/v2/accessToken',
    'https://api.linkedin.com/v2/userinfo',
  ]);
  const { LinkedinPageProvider } = load(linkedinPage, {
    ...deps,
    '@gitroom/nestjs-libraries/integrations/social/linkedin.provider': {
      LinkedinProvider,
    },
  });
  const page = new LinkedinPageProvider();
  assert.equal(personal.oneTimeToken, false);
  assert.equal(page.oneTimeToken, true);
  assert.ok(page.scopes.includes('w_organization_social'));
});

test(
  'Postgres serializes concurrent channel refresh and leaves a healthy channel active',
  {
    skip: !process.env.POSTIZ_OAUTH_TEST_DATABASE_URL,
  },
  async () => {
    const url = new URL(process.env.POSTIZ_OAUTH_TEST_DATABASE_URL);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.pathname, '/postiz_oauth_test');
    const { PrismaClient } = require('@prisma/client');
    const db = new PrismaClient({ datasourceUrl: url.href });
    const { IntegrationRepository } = load(integrationRepository, {
      '@nestjs/common': { Injectable: decorator },
      '@gitroom/nestjs-libraries/upload/upload.factory': {
        UploadFactory: { createStorage: () => ({}) },
      },
    });
    const repository = new IntegrationRepository(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { model: db }
    );
    const team = await db.organization.create({
      data: { name: 'Postiz OAuth fixture' },
    });
    try {
      const original = await db.integration.create({
        data: {
          providerIdentifier: 'x',
          type: 'social',
          internalId: 'person',
          name: 'Fixture',
          organizationId: team.id,
          token: 'oauth2:old',
          refreshToken: 'old-refresh',
        },
      });
      let grants = 0;
      const rotate = async (token) => {
        grants++;
        assert.equal(token, 'old-refresh');
        await new Promise((resolve) => setTimeout(resolve, 75));
        return {
          accessToken: 'oauth2:new',
          refreshToken: 'new-refresh',
          expiresIn: 7200,
        };
      };
      const [a, b] = await Promise.all([
        repository.refreshRotatingTokens(original, rotate),
        repository.refreshRotatingTokens(original, rotate),
      ]);
      assert.equal(grants, 1);
      assert.equal(a.tokens.accessToken, 'oauth2:new');
      assert.equal(b.tokens.accessToken, 'oauth2:new');
      const saved = await db.integration.findUniqueOrThrow({
        where: { id: original.id },
      });
      assert.equal(saved.refreshToken, 'new-refresh');
      assert.equal(saved.refreshNeeded, false);
      await assert.rejects(
        repository.refreshRotatingTokens(saved, async () => {
          throw new Error('temporary X failure');
        }),
        /temporary X failure/
      );
      const afterFailure = await db.integration.findUniqueOrThrow({
        where: { id: original.id },
      });
      assert.equal(afterFailure.refreshNeeded, false);
      assert.equal(afterFailure.refreshToken, 'new-refresh');
      await db.integration.update({
        where: { id: original.id },
        data: { tokenExpiration: new Date(0) },
      });
      const afterExpiry = await repository.refreshRotatingTokens(
        original,
        async (token) => {
          assert.equal(token, 'new-refresh');
          return {
            accessToken: 'oauth2:latest',
            refreshToken: 'latest-refresh',
            expiresIn: 7200,
          };
        }
      );
      assert.equal(afterExpiry.tokens.accessToken, 'oauth2:latest');
    } finally {
      await db.integration.deleteMany({ where: { organizationId: team.id } });
      await db.organization.delete({ where: { id: team.id } });
      await db.$disconnect();
    }
  }
);
