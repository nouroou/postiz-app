import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { afterEach, test } from 'node:test';
import {
  createMediaProxyServer,
  parseBoolean,
  readConfiguration,
  validateObjectKey,
} from '../src/server.mjs';

const servers = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise((resolve) => {
          server.close(resolve);
        })
    )
  );
});

async function send(method, path, signUrl) {
  const configuration = {
    bucket: 'private-bucket',
    expirationSeconds: 3600,
  };
  const server = createMediaProxyServer({
    configuration,
    client: {},
    signUrl,
  });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();

  return new Promise((resolve, reject) => {
    const outgoing = request(
      { host: '127.0.0.1', port, method, path },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks).toString(),
          })
        );
      }
    );
    outgoing.on('error', reject);
    outgoing.end();
  });
}

test('parses path-style configuration explicitly', () => {
  assert.equal(parseBoolean(undefined), false);
  assert.equal(parseBoolean('false'), false);
  assert.equal(parseBoolean('TRUE'), true);
  assert.throws(() => parseBoolean('yes'), /true.*false/);
});

test('validates required configuration without exposing values', () => {
  assert.throws(() => readConfiguration({}), /S3_ENDPOINT/);
  assert.throws(
    () =>
      readConfiguration({
        PORT: '8080',
        S3_ENDPOINT: 'https://storage.example.com',
        S3_REGION: 'auto',
        S3_BUCKET: 'bucket',
        S3_ACCESS_KEY: 'access',
        S3_SECRET_KEY: 'secret',
        PRESIGNED_URL_EXPIRATION_SECONDS: '59',
      }),
    /between 60 and 86400/
  );
});

test('accepts safe nested keys and rejects traversal-like keys', () => {
  assert.equal(
    validateObjectKey('/media/folder/photo.jpg'),
    'folder/photo.jpg'
  );
  assert.equal(validateObjectKey('/media/'), null);
  assert.equal(validateObjectKey('/media/../secret'), null);
  assert.equal(validateObjectKey('/media/folder/%2e%2e/secret'), null);
  assert.equal(validateObjectKey('/media/a%00b'), null);
  assert.equal(validateObjectKey(`/media/${'a'.repeat(1025)}`), null);
});

test('GET redirects with a signed GetObject command', async () => {
  const result = await send('GET', '/media/photo.jpg', async (_, command) => {
    assert.equal(command.constructor.name, 'GetObjectCommand');
    assert.equal(command.input.Bucket, 'private-bucket');
    assert.equal(command.input.Key, 'photo.jpg');
    return 'https://signed.example/get';
  });
  assert.equal(result.statusCode, 307);
  assert.equal(result.headers.location, 'https://signed.example/get');
});

test('HEAD redirects with a signed HeadObject command and no body', async () => {
  const result = await send('HEAD', '/media/video.mp4', async (_, command) => {
    assert.equal(command.constructor.name, 'HeadObjectCommand');
    assert.equal(command.input.Key, 'video.mp4');
    return 'https://signed.example/head';
  });
  assert.equal(result.statusCode, 307);
  assert.equal(result.headers.location, 'https://signed.example/head');
  assert.equal(result.body, '');
});

test('health and invalid methods expose no bucket operations', async () => {
  let calls = 0;
  const signUrl = async () => {
    calls += 1;
    return 'https://signed.example';
  };
  const health = await send('GET', '/healthz', signUrl);
  assert.equal(health.statusCode, 200);
  assert.deepEqual(JSON.parse(health.body), { status: 'ok' });

  const upload = await send('POST', '/media/photo.jpg', signUrl);
  assert.equal(upload.statusCode, 405);

  const missing = await send('GET', '/not-media', signUrl);
  assert.equal(missing.statusCode, 404);
  assert.equal(calls, 0);
});
