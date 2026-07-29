import { S3Client } from '@aws-sdk/client-s3';

export interface S3Configuration {
  accessKey: string;
  secretKey: string;
  region: string;
  bucket: string;
  bucketUrl: string;
  endpoint?: string;
  forcePathStyle: boolean;
}

function requiredEnvironmentValue(
  environment: NodeJS.ProcessEnv,
  key: string
): string {
  const value = environment[key]?.trim();
  if (!value) {
    throw new Error(
      `S3 storage is configured, but the required ${key} variable is missing.`
    );
  }
  return value;
}

export function parseS3ForcePathStyle(value?: string): boolean {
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

  throw new Error('S3_FORCE_PATH_STYLE must be either "true" or "false".');
}

function validateHttpUrl(value: string, key: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${key} must be a valid HTTP or HTTPS URL.`);
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`${key} must be a valid HTTP or HTTPS URL.`);
  }
  if (url.username || url.password) {
    throw new Error(`${key} must not contain credentials.`);
  }

  return value.replace(/\/+$/, '');
}

export function getS3Configuration(
  environment: NodeJS.ProcessEnv = process.env
): S3Configuration {
  const endpoint = environment.S3_ENDPOINT?.trim();

  return {
    accessKey: requiredEnvironmentValue(environment, 'S3_ACCESS_KEY'),
    secretKey: requiredEnvironmentValue(environment, 'S3_SECRET_KEY'),
    region: requiredEnvironmentValue(environment, 'S3_REGION'),
    bucket: requiredEnvironmentValue(environment, 'S3_BUCKET'),
    bucketUrl: validateHttpUrl(
      requiredEnvironmentValue(environment, 'S3_BUCKET_URL'),
      'S3_BUCKET_URL'
    ),
    ...(endpoint ? { endpoint: validateHttpUrl(endpoint, 'S3_ENDPOINT') } : {}),
    forcePathStyle: parseS3ForcePathStyle(environment.S3_FORCE_PATH_STYLE),
  };
}

export function createS3Client(configuration: S3Configuration): S3Client {
  return new S3Client({
    region: configuration.region,
    credentials: {
      accessKeyId: configuration.accessKey,
      secretAccessKey: configuration.secretKey,
    },
    ...(configuration.endpoint ? { endpoint: configuration.endpoint } : {}),
    forcePathStyle: configuration.forcePathStyle,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

export function buildPublicObjectUrl(baseUrl: string, key: string): string {
  const normalizedBaseUrl = validateHttpUrl(baseUrl.trim(), 'Bucket URL');
  const normalizedKey = key.replace(/^\/+/, '');
  if (!normalizedKey) {
    throw new Error('Cannot create a public object URL without an object key.');
  }

  const encodedKey = normalizedKey
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${normalizedBaseUrl}/${encodedKey}`;
}

export function getS3PublicObjectUrl(
  key: string,
  environment: NodeJS.ProcessEnv = process.env
): string {
  return buildPublicObjectUrl(
    requiredEnvironmentValue(environment, 'S3_BUCKET_URL'),
    key
  );
}

export function getPublicStorageBaseUrl(
  environment: NodeJS.ProcessEnv = process.env
): string | undefined {
  switch (environment.STORAGE_PROVIDER || 'local') {
    case 's3':
      return validateHttpUrl(
        requiredEnvironmentValue(environment, 'S3_BUCKET_URL'),
        'S3_BUCKET_URL'
      );
    case 'cloudflare': {
      return validateHttpUrl(
        requiredEnvironmentValue(environment, 'CLOUDFLARE_BUCKET_URL'),
        'CLOUDFLARE_BUCKET_URL'
      );
    }
    case 'local':
      return environment.FRONTEND_URL
        ? `${environment.FRONTEND_URL.replace(/\/+$/, '')}/uploads`
        : undefined;
    default:
      return undefined;
  }
}
