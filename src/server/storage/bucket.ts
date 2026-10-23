import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

export interface StoredObject {
  key: string;
  size: number;
  lastModified: number;
}

/** Minimal S3-shaped surface so the backup logic works against Railway Buckets, any S3, or an in-memory fake in tests. */
export interface ObjectStore {
  put(key: string, body: Buffer | string, contentType?: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  list(prefix: string): Promise<StoredObject[]>;
  delete(key: string): Promise<void>;
  describe(): string;
}

export class MemoryStore implements ObjectStore {
  objects = new Map<string, { body: Buffer; at: number }>();
  async put(key: string, body: Buffer | string) {
    this.objects.set(key, { body: Buffer.isBuffer(body) ? body : Buffer.from(body), at: Date.now() });
  }
  async get(key: string) {
    return this.objects.get(key)?.body ?? null;
  }
  async list(prefix: string) {
    return [...this.objects].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, size: v.body.length, lastModified: v.at })).sort((a, b) => a.key.localeCompare(b.key));
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
  describe() {
    return "memory";
  }
}

export class S3Store implements ObjectStore {
  private client: S3Client;
  constructor(private cfg: { endpoint?: string; bucket: string; accessKeyId: string; secretAccessKey: string; region: string }) {
    this.client = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint,
      forcePathStyle: !!cfg.endpoint, // S3-compatible stores (incl. Railway Buckets) generally want path-style
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    });
  }
  async put(key: string, body: Buffer | string, contentType = "application/octet-stream") {
    await this.client.send(new PutObjectCommand({ Bucket: this.cfg.bucket, Key: key, Body: body, ContentType: contentType }));
  }
  async get(key: string) {
    try {
      const r = await this.client.send(new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
      const bytes = await r.Body?.transformToByteArray();
      return bytes ? Buffer.from(bytes) : null;
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === "NoSuchKey" || name === "NotFound") return null;
      throw e;
    }
  }
  async list(prefix: string) {
    const out: StoredObject[] = [];
    let token: string | undefined;
    do {
      const r = await this.client.send(new ListObjectsV2Command({ Bucket: this.cfg.bucket, Prefix: prefix, ContinuationToken: token }));
      for (const o of r.Contents ?? []) if (o.Key) out.push({ key: o.Key, size: o.Size ?? 0, lastModified: o.LastModified?.getTime() ?? 0 });
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }
  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
  }
  describe() {
    return `s3:${this.cfg.bucket}`;
  }
}

/** Accepts either explicit BUCKET_* names or the AWS-style / Railway names, whichever the host provides. */
export function objectStoreFromEnv(env: NodeJS.ProcessEnv = process.env): ObjectStore | null {
  const pick = (...names: string[]) => names.map((n) => env[n]).find((v) => v && v.trim())?.trim();
  const bucket = pick("BUCKET_NAME", "BUCKET", "AWS_S3_BUCKET_NAME", "S3_BUCKET");
  const accessKeyId = pick("BUCKET_ACCESS_KEY_ID", "ACCESS_KEY_ID", "AWS_ACCESS_KEY_ID");
  const secretAccessKey = pick("BUCKET_SECRET_ACCESS_KEY", "SECRET_ACCESS_KEY", "AWS_SECRET_ACCESS_KEY");
  if (!bucket || !accessKeyId || !secretAccessKey) return null;
  const endpoint = pick("BUCKET_ENDPOINT", "ENDPOINT", "AWS_ENDPOINT_URL", "AWS_ENDPOINT_URL_S3", "S3_ENDPOINT");
  const region = pick("BUCKET_REGION", "REGION", "AWS_DEFAULT_REGION", "AWS_REGION") ?? "auto";
  return new S3Store({ endpoint, bucket, accessKeyId, secretAccessKey, region });
}
