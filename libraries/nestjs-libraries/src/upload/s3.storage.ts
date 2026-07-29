import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import 'multer';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { IUploadProvider } from './upload.interface';
import { isSafePublicHttpsUrl } from '@gitroom/nestjs-libraries/dtos/webhooks/webhook.url.validator';
import { ssrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { parseDataUrl } from '@gitroom/nestjs-libraries/upload/data.url';
import {
  buildPublicObjectUrl,
  createS3Client,
  S3Configuration,
} from '@gitroom/nestjs-libraries/upload/s3.config';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { fromBuffer } = require('file-type');

const ALLOWED_MIME_TYPES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/tiff',
  'video/mp4',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/ogg',
]);

class S3Storage implements IUploadProvider {
  private _client: S3Client;

  constructor(private configuration: S3Configuration) {
    this._client = createS3Client(configuration);
  }

  async uploadSimple(path: string) {
    const dataUrl = path.startsWith('data:') ? parseDataUrl(path) : null;

    let body: Buffer;
    if (dataUrl) {
      body = dataUrl.buffer;
    } else {
      if (!(await isSafePublicHttpsUrl(path))) {
        throw new Error('Unsafe URL');
      }
      const loadImage = await fetch(path, {
        // @ts-ignore — undici option, not in lib.dom fetch types
        dispatcher: ssrfSafeDispatcher,
      });
      body = Buffer.from(await loadImage.arrayBuffer());
    }
    const detected = await fromBuffer(body);
    if (!detected || !ALLOWED_MIME_TYPES.has(detected.mime)) {
      throw new Error('Unsupported file type.');
    }
    const extension = detected.ext;
    const safeContentType = detected.mime;
    const id = makeId(10);

    const command = new PutObjectCommand({
      Bucket: this.configuration.bucket,
      Key: `${id}.${extension}`,
      Body: body,
      ContentType: safeContentType,
    });
    await this._client.send(command);

    return buildPublicObjectUrl(
      this.configuration.bucketUrl,
      `${id}.${extension}`
    );
  }

  async uploadFile(file: Express.Multer.File): Promise<any> {
    try {
      const detected = await fromBuffer(file.buffer);
      if (!detected || !ALLOWED_MIME_TYPES.has(detected.mime)) {
        throw new Error('Unsupported file type.');
      }
      const id = makeId(10);
      const extension = detected.ext;
      const safeContentType = detected.mime;

      const command = new PutObjectCommand({
        Bucket: this.configuration.bucket,
        Key: `${id}.${extension}`,
        Body: file.buffer,
        ContentType: safeContentType,
      });
      await this._client.send(command);

      return {
        filename: `${id}.${extension}`,
        mimetype: file.mimetype,
        size: file.size,
        buffer: file.buffer,
        originalname: `${id}.${extension}`,
        fieldname: 'file',
        path: buildPublicObjectUrl(
          this.configuration.bucketUrl,
          `${id}.${extension}`
        ),
        destination: buildPublicObjectUrl(
          this.configuration.bucketUrl,
          `${id}.${extension}`
        ),
        encoding: '7bit',
        stream: file.buffer as any,
      };
    } catch (error) {
      console.error('Error uploading file to S3.');
      throw error;
    }
  }

  async removeFile(filePath: string): Promise<void> {
    const publicBase = `${this.configuration.bucketUrl.replace(/\/+$/, '')}/`;
    if (!filePath.startsWith(publicBase)) {
      throw new Error('Cannot remove an S3 object outside S3_BUCKET_URL.');
    }
    const key = decodeURIComponent(filePath.slice(publicBase.length));
    if (!key) {
      throw new Error('Cannot remove an S3 object without an object key.');
    }
    const command = new DeleteObjectCommand({
      Bucket: this.configuration.bucket,
      Key: key,
    });
    await this._client.send(command);
  }
}

export { S3Storage };
export default S3Storage;
