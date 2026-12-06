const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { after, test } = require('node:test');
const { runInNewContext } = require('node:vm');

const imageApp = process.argv[2];
if (!imageApp) throw new Error('Expected the path to the original Postiz app directory');

const fixture = mkdtempSync(join(tmpdir(), 'postiz-linkedin-test-'));
after(() => rmSync(fixture, { recursive: true, force: true }));

const personalScopes = ['openid', 'profile', 'w_member_social'];
const pageScopes = [
  ...personalScopes, 'r_basicprofile', 'rw_organization_admin',
  'w_organization_social', 'r_organization_social',
];
const services = ['backend', 'orchestrator'];
const files = services.map((service) => {
  const directory = `apps/${service}/dist/libraries/nestjs-libraries/src/integrations/social`;
  return {
    service,
    member: join(directory, 'linkedin.provider.js'),
    page: join(directory, 'linkedin.page.provider.js'),
  };
});
const tokenUrl = 'https://www.linkedin.com/oauth/v2/accessToken';
const userInfoUrl = 'https://api.linkedin.com/v2/userinfo';
const origin = 'https://postiz.example.test';

for (const { member, page } of files) {
  mkdirSync(dirname(join(fixture, member)), { recursive: true });
  for (const path of [member, page]) copyFileSync(join(imageApp, path), join(fixture, path));
}

function patch() {
  return spawnSync(process.execPath, [join(__dirname, 'patch-personal-linkedin.cjs'), fixture],
    { encoding: 'utf8' });
}

// Run the compiled provider with only its import-time dependencies and HTTP transport mocked.
function loadProvider(relativePath, fetch, parent) {
  const exports = {};
  const stubs = {
    tslib: {
      __importDefault: (value) => ({ default: value }),
      __decorate: (_decorators, target) => target,
      __metadata: () => () => {},
    },
    '../../services/make.is': { makeId: (length) => 'a'.repeat(length) },
    '../social.abstract': {
      SocialAbstract: class {
        checkScopes(required, granted) {
          assert.ok(required.every((scope) => granted.split(' ').includes(scope)));
        }
      },
    },
    '../../../../helpers/src/decorators/post.plug': { PostPlug: () => () => {} },
    '../../../../helpers/src/decorators/plug.decorator': { Plug: () => () => {} },
    '../../chat/rules.description.decorator': { Rules: () => () => {} },
    './linkedin.provider': parent,
  };
  runInNewContext(readFileSync(join(fixture, relativePath), 'utf8'), {
    exports, fetch, URLSearchParams,
    process: { env: { FRONTEND_URL: origin, LINKEDIN_CLIENT_ID: 'client-test' } },
    require: (id) => stubs[id] ?? {},
  }, { filename: relativePath });
  return exports;
}

test('rejects an unexpected image before changing any provider, then patches the pinned image', () => {
  const first = join(fixture, files[0].member);
  const second = join(fixture, files[1].member);
  writeFileSync(second, 'unrecognized build');
  const rejected = patch();
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /Unexpected LinkedIn provider/);
  assert.deepEqual(readFileSync(first), readFileSync(join(imageApp, files[0].member)));
  copyFileSync(join(imageApp, files[1].member), second);
  const accepted = patch();
  assert.equal(accepted.status, 0, accepted.stderr);
});

for (const { service, member, page } of files) {
  test(`${service}: OAuth URL, token exchange and refresh use member identity`, async () => {
    const requests = [];
    const grants = [];
    const fetch = async (url, options) => {
      requests.push(url);
      if (url === tokenUrl) {
        assert.equal(options.body.get('client_id'), 'client-test');
        grants.push(options.body.get('grant_type'));
        return { json: async () => ({
          access_token: 'token-test',
          expires_in: 3600,
          scope: 'openid profile email w_member_social',
        }) };
      }
      assert.equal(url, userInfoUrl);
      assert.equal(options.headers.Authorization, 'Bearer token-test');
      return { json: async () => ({ sub: 'member-test', name: 'Example Member' }) };
    };
    const { LinkedinProvider } = loadProvider(member, fetch);
    const personal = new LinkedinProvider();
    assert.equal(personal.oneTimeToken, false);
    const auth = await personal.generateAuthUrl();
    const url = new URL(auth.url);
    assert.equal(url.searchParams.get('client_id'), 'client-test');
    assert.equal(url.searchParams.get('redirect_uri'), `${origin}/integrations/social/linkedin`);
    assert.equal(url.searchParams.get('scope'), personalScopes.join(' '));
    assert.equal(url.searchParams.has('prompt'), false);
    assert.equal(url.searchParams.get('state'), auth.state);
    const accounts = [
      await personal.authenticate({ code: 'code-test' }),
      await personal.refreshToken('refresh-test'),
    ];
    for (const account of accounts) {
      assert.equal(account.id, 'member-test');
      assert.equal(account.name, 'Example Member');
      assert.equal(account.accessToken, 'token-test');
      assert.equal(account.refreshToken, undefined);
      assert.equal(account.username, undefined);
    }
    assert.deepEqual(requests, [tokenUrl, userInfoUrl, tokenUrl, userInfoUrl]);
    assert.deepEqual(grants, ['authorization_code', 'refresh_token']);
  });

  test(`${service}: the company-page provider keeps its original OAuth contract`, async () => {
    const patchedPage = readFileSync(join(fixture, page), 'utf8');
    assert.equal(
      patchedPage.replace('        this.oneTimeToken = true;\n', ''),
      readFileSync(join(imageApp, page), 'utf8'),
    );
    const parent = loadProvider(member);
    const { LinkedinPageProvider } = loadProvider(page, undefined, parent);
    const company = new LinkedinPageProvider();
    assert.equal(company.oneTimeToken, true);
    const { url } = await company.generateAuthUrl();
    const params = new URL(url).searchParams;
    assert.equal(params.get('redirect_uri'), `${origin}/integrations/social/linkedin-page`);
    assert.equal(params.get('scope'), pageScopes.join(' '));
    assert.equal(params.get('prompt'), 'none');
  });
}
