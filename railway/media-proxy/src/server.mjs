import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import {
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const DEFAULT_PORT = 8080;
const DEFAULT_EXPIRATION_SECONDS = 3600;
const MIN_EXPIRATION_SECONDS = 60;
const MAX_EXPIRATION_SECONDS = 86_400;
const MAX_KEY_BYTES = 1024;

function requireValue(environment, key) {
  const value = environment[key]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

export function parseBoolean(value, key = 'S3_FORCE_PATH_STYLE') {
  if (value === undefined || value.trim() === '') {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  throw new Error(`${key} must be either "true" or "false".`);
}

function parseInteger(value, fallback, key, minimum, maximum) {
  const candidate =
    value === undefined || value.trim() === '' ? fallback : value;
  if (!/^\d+$/.test(String(candidate))) {
    throw new Error(`${key} must be an integer.`);
  }
  const parsed = Number(candidate);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${key} must be between ${minimum} and ${maximum}.`);
  }
  return parsed;
}

function parseEndpoint(value) {
  let endpoint;
  try {
    endpoint = new URL(value);
  } catch {
    throw new Error('S3_ENDPOINT must be a valid HTTP or HTTPS URL.');
  }
  if (
    !['http:', 'https:'].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password
  ) {
    throw new Error(
      'S3_ENDPOINT must be an HTTP or HTTPS URL without credentials.'
    );
  }
  return value.replace(/\/+$/, '');
}

export function readConfiguration(environment = process.env) {
  return {
    port: parseInteger(environment.PORT, DEFAULT_PORT, 'PORT', 1, 65_535),
    endpoint: parseEndpoint(requireValue(environment, 'S3_ENDPOINT')),
    region: requireValue(environment, 'S3_REGION'),
    bucket: requireValue(environment, 'S3_BUCKET'),
    accessKey: requireValue(environment, 'S3_ACCESS_KEY'),
    secretKey: requireValue(environment, 'S3_SECRET_KEY'),
    forcePathStyle: parseBoolean(environment.S3_FORCE_PATH_STYLE),
    expirationSeconds: parseInteger(
      environment.PRESIGNED_URL_EXPIRATION_SECONDS,
      DEFAULT_EXPIRATION_SECONDS,
      'PRESIGNED_URL_EXPIRATION_SECONDS',
      MIN_EXPIRATION_SECONDS,
      MAX_EXPIRATION_SECONDS
    ),
  };
}

export function validateObjectKey(rawUrl) {
  const rawPath = rawUrl.split('?', 1)[0];
  if (!rawPath.startsWith('/media/')) {
    return null;
  }

  const encodedKey = rawPath.slice('/media/'.length);
  if (!encodedKey || encodedKey.length > MAX_KEY_BYTES * 3) {
    return null;
  }

  let key;
  try {
    key = decodeURIComponent(encodedKey);
  } catch {
    return null;
  }

  if (
    !key ||
    Buffer.byteLength(key, 'utf8') > MAX_KEY_BYTES ||
    /[\u0000-\u001f\u007f\\]/.test(key)
  ) {
    return null;
  }

  const segments = key.split('/');
  if (
    segments.some(
      (segment) => segment === '' || segment === '.' || segment === '..'
    )
  ) {
    return null;
  }

  return key;
}

export function createMediaProxyServer({
  configuration,
  client,
  signUrl = getSignedUrl,
}) {
  return createServer(async (request, response) => {
    const method = request.method || '';
    const rawUrl = request.url || '';

    if (method === 'GET' && rawUrl.split('?', 1)[0] === '/healthz') {
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end('{"status":"ok"}');
      return;
    }

    if (!rawUrl.split('?', 1)[0].startsWith('/media/')) {
      response.writeHead(404, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(method === 'HEAD' ? undefined : 'Not found');
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      response.writeHead(405, {
        allow: 'GET, HEAD',
        'content-type': 'text/plain; charset=utf-8',
      });
      response.end('Method not allowed');
      return;
    }

    const key = validateObjectKey(rawUrl);
    if (!key) {
      response.writeHead(400, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(method === 'HEAD' ? undefined : 'Invalid media key');
      return;
    }

    try {
      const command =
        method === 'HEAD'
          ? new HeadObjectCommand({
              Bucket: configuration.bucket,
              Key: key,
            })
          : new GetObjectCommand({
              Bucket: configuration.bucket,
              Key: key,
            });
      const location = await signUrl(client, command, {
        expiresIn: configuration.expirationSeconds,
      });
      response.writeHead(307, {
        location,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      response.end();
    } catch {
      response.writeHead(500, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(method === 'HEAD' ? undefined : 'Unable to access media');
    }
  });
}

export function start(environment = process.env) {
  const configuration = readConfiguration(environment);
  const client = new S3Client({
    region: configuration.region,
    endpoint: configuration.endpoint,
    credentials: {
      accessKeyId: configuration.accessKey,
      secretAccessKey: configuration.secretKey,
    },
    forcePathStyle: configuration.forcePathStyle,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const server = createMediaProxyServer({ configuration, client });
  server.listen(configuration.port, '0.0.0.0', () => {
    console.log(`Media proxy listening on port ${configuration.port}`);
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down media proxy`);
    const forceShutdown = setTimeout(() => {
      console.error('Media proxy shutdown timed out');
      process.exit(1);
    }, 10_000);
    forceShutdown.unref();
    server.close((error) => {
      clearTimeout(forceShutdown);
      if (error) {
        console.error('Media proxy shutdown failed');
        process.exit(1);
      }
      process.exit(0);
    });
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    start();
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.message
        : 'Invalid media proxy configuration'
    );
    process.exit(1);
  }
}
