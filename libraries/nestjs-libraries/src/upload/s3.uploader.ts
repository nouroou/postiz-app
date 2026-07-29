import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Request, Response } from 'express';
import path from 'path';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import {
  createS3Client,
  getS3Configuration,
  getS3PublicObjectUrl,
  S3Configuration,
} from '@gitroom/nestjs-libraries/upload/s3.config';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { fromBuffer } = require('file-type');

const ALLOWED_EXT_TO_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.mp4': 'video/mp4',
};
const OBJECT_KEY_PATTERN = /^[A-Za-z0-9]{20}\.[A-Za-z0-9]+$/;
const MAX_MULTIPART_PARTS = 10_000;
const PRESIGNED_PART_EXPIRATION_SECONDS = 3600;

function normalizeExtension(filename: string): string | null {
  const ext = path.extname(filename || '').toLowerCase();
  return ALLOWED_EXT_TO_MIME[ext] ? ext : null;
}

function isValidObjectKey(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length <= 255 &&
    OBJECT_KEY_PATTERN.test(key) &&
    normalizeExtension(key) !== null
  );
}

function isValidUploadId(uploadId: unknown): uploadId is string {
  return (
    typeof uploadId === 'string' &&
    uploadId.length > 0 &&
    uploadId.length <= 1024 &&
    !/[\u0000-\u001f\u007f]/.test(uploadId)
  );
}

function parsePartNumber(partNumber: unknown): number | null {
  const parsed =
    typeof partNumber === 'number'
      ? partNumber
      : typeof partNumber === 'string' && /^\d+$/.test(partNumber)
      ? Number(partNumber)
      : Number.NaN;
  return Number.isInteger(parsed) &&
    parsed >= 1 &&
    parsed <= MAX_MULTIPART_PARTS
    ? parsed
    : null;
}

function isValidCompletedParts(
  parts: unknown
): parts is { ETag: string; PartNumber: number }[] {
  if (
    !Array.isArray(parts) ||
    parts.length === 0 ||
    parts.length > MAX_MULTIPART_PARTS
  ) {
    return false;
  }

  let previousPartNumber = 0;
  return parts.every((part) => {
    const partNumber = parsePartNumber(part?.PartNumber);
    const valid =
      partNumber !== null &&
      partNumber > previousPartNumber &&
      typeof part?.ETag === 'string' &&
      part.ETag.length > 0 &&
      part.ETag.length <= 256 &&
      !/[\u0000-\u001f\u007f]/.test(part.ETag);
    if (valid) {
      previousPartNumber = partNumber;
    }
    return valid;
  });
}

let s3Client: S3Client | null = null;
let s3Configuration: S3Configuration | null = null;

function getClientAndConfiguration() {
  if (!s3Configuration) {
    s3Configuration = getS3Configuration();
  }
  if (!s3Client) {
    s3Client = createS3Client(s3Configuration);
  }
  return { client: s3Client, configuration: s3Configuration };
}

function generateRandomString() {
  return makeId(20);
}

function badRequest(res: Response, message = 'Invalid multipart request.') {
  return res.status(400).json({ message });
}

function serverError(res: Response) {
  return res.status(500).json({ message: 'S3 operation failed.' });
}

export default async function handleS3Upload(
  endpoint: string,
  req: Request,
  res: Response
) {
  switch (endpoint) {
    case 'create-multipart-upload':
      return createMultipartUpload(req, res);
    case 'prepare-upload-parts':
      return prepareUploadParts(req, res);
    case 'complete-multipart-upload':
      return completeMultipartUpload(req, res);
    case 'list-parts':
      return listParts(req, res);
    case 'abort-multipart-upload':
      return abortMultipartUpload(req, res);
    case 'sign-part':
      return signPart(req, res);
    default:
      return res.status(404).end();
  }
}

export async function simpleUpload(
  data: Buffer,
  _originalFilename: string,
  _contentType: string
) {
  const detected = await fromBuffer(data);
  if (
    !detected ||
    !Object.values(ALLOWED_EXT_TO_MIME).includes(detected.mime)
  ) {
    throw new Error('Unsupported file type.');
  }
  const randomFilename = `${generateRandomString()}.${detected.ext}`;
  const { client, configuration } = getClientAndConfiguration();

  await client.send(
    new PutObjectCommand({
      Bucket: configuration.bucket,
      Key: randomFilename,
      Body: data,
      ContentType: detected.mime,
    })
  );

  return getS3PublicObjectUrl(randomFilename);
}

export async function createMultipartUpload(req: Request, res: Response) {
  const { file, fileHash } = req.body || {};
  const safeExt = normalizeExtension(file?.name || '');
  if (!safeExt) {
    return badRequest(res, 'Unsupported file type.');
  }
  if (
    fileHash !== undefined &&
    (typeof fileHash !== 'string' || fileHash.length > 128)
  ) {
    return badRequest(res);
  }

  const randomFilename = generateRandomString() + safeExt;
  const { client, configuration } = getClientAndConfiguration();

  try {
    const response = await client.send(
      new CreateMultipartUploadCommand({
        Bucket: configuration.bucket,
        Key: randomFilename,
        ContentType: ALLOWED_EXT_TO_MIME[safeExt],
        ...(fileHash
          ? {
              Metadata: {
                'file-hash': fileHash,
              },
            }
          : {}),
      })
    );
    if (!response.UploadId || !response.Key) {
      return serverError(res);
    }
    return res.status(200).json({
      uploadId: response.UploadId,
      key: response.Key,
    });
  } catch {
    return serverError(res);
  }
}

export async function prepareUploadParts(req: Request, res: Response) {
  const { partData } = req.body || {};
  if (
    !isValidObjectKey(partData?.key) ||
    !isValidUploadId(partData?.uploadId) ||
    !Array.isArray(partData?.parts) ||
    partData.parts.length === 0 ||
    partData.parts.length > MAX_MULTIPART_PARTS
  ) {
    return badRequest(res);
  }

  const partNumbers = partData.parts.map((part: { number?: unknown }) =>
    parsePartNumber(part?.number)
  );
  if (partNumbers.some((partNumber: number | null) => partNumber === null)) {
    return badRequest(res);
  }

  const { client, configuration } = getClientAndConfiguration();
  const presignedUrls: Record<number, string> = {};
  try {
    for (const partNumber of partNumbers as number[]) {
      const command = new UploadPartCommand({
        Bucket: configuration.bucket,
        Key: partData.key,
        PartNumber: partNumber,
        UploadId: partData.uploadId,
      });
      presignedUrls[partNumber] = await getSignedUrl(client, command, {
        expiresIn: PRESIGNED_PART_EXPIRATION_SECONDS,
      });
    }
    return res.status(200).json({ presignedUrls });
  } catch {
    return serverError(res);
  }
}

export async function listParts(req: Request, res: Response) {
  const { key, uploadId } = req.body || {};
  if (!isValidObjectKey(key) || !isValidUploadId(uploadId)) {
    return badRequest(res);
  }

  const { client, configuration } = getClientAndConfiguration();
  try {
    const response = await client.send(
      new ListPartsCommand({
        Bucket: configuration.bucket,
        Key: key,
        UploadId: uploadId,
      })
    );
    return res.status(200).json(response.Parts || []);
  } catch {
    return serverError(res);
  }
}

export async function completeMultipartUpload(req: Request, res: Response) {
  const { key, uploadId, parts } = req.body || {};
  if (
    !isValidObjectKey(key) ||
    !isValidUploadId(uploadId) ||
    !isValidCompletedParts(parts)
  ) {
    return badRequest(res);
  }

  const { client, configuration } = getClientAndConfiguration();
  let completed = false;
  try {
    const response = await client.send(
      new CompleteMultipartUploadCommand({
        Bucket: configuration.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: { Parts: parts },
      })
    );
    completed = true;

    const expectedMime = ALLOWED_EXT_TO_MIME[normalizeExtension(key)!];
    const objectPrefix = await client.send(
      new GetObjectCommand({
        Bucket: configuration.bucket,
        Key: key,
        Range: 'bytes=0-4100',
      })
    );
    const chunks: Buffer[] = [];
    for await (const chunk of objectPrefix.Body as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const detected = await fromBuffer(Buffer.concat(chunks));

    if (!detected || detected.mime !== expectedMime) {
      await client.send(
        new DeleteObjectCommand({
          Bucket: configuration.bucket,
          Key: key,
        })
      );
      return badRequest(res, 'File contents do not match declared type.');
    }

    response.Location = getS3PublicObjectUrl(key);
    return response;
  } catch {
    if (completed) {
      await client
        .send(
          new DeleteObjectCommand({
            Bucket: configuration.bucket,
            Key: key,
          })
        )
        .catch(() => undefined);
    }
    return serverError(res);
  }
}

export async function abortMultipartUpload(req: Request, res: Response) {
  const { key, uploadId } = req.body || {};
  if (!isValidObjectKey(key) || !isValidUploadId(uploadId)) {
    return badRequest(res);
  }

  const { client, configuration } = getClientAndConfiguration();
  try {
    const response = await client.send(
      new AbortMultipartUploadCommand({
        Bucket: configuration.bucket,
        Key: key,
        UploadId: uploadId,
      })
    );
    return res.status(200).json(response);
  } catch {
    return serverError(res);
  }
}

export async function signPart(req: Request, res: Response) {
  const { key, uploadId } = req.body || {};
  const partNumber = parsePartNumber(req.body?.partNumber);
  if (
    !isValidObjectKey(key) ||
    !isValidUploadId(uploadId) ||
    partNumber === null
  ) {
    return badRequest(res);
  }

  const { client, configuration } = getClientAndConfiguration();
  try {
    const command = new UploadPartCommand({
      Bucket: configuration.bucket,
      Key: key,
      PartNumber: partNumber,
      UploadId: uploadId,
    });
    const url = await getSignedUrl(client, command, {
      expiresIn: PRESIGNED_PART_EXPIRATION_SECONDS,
    });
    return res.status(200).json({ url });
  } catch {
    return serverError(res);
  }
}
