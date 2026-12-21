import {
  Injectable,
  NestMiddleware,
  Logger,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request, Response, NextFunction } from 'express';
import { createHmac, timingSafeEqual } from 'crypto';
import Redis from 'ioredis';

/**
 * Verifies HMAC signatures on inbound webhook requests and guards against
 * replay attacks by reserving each nonce in Redis.
 *
 * The middleware is injectable so it can share the application's Redis
 * connection and read secrets from ConfigService. A missing secret disables
 * only the webhook it protects (503) instead of crashing the app at boot.
 */
@Injectable()
export class WebhookSignatureMiddleware
  implements NestMiddleware, OnModuleDestroy
{
  private readonly logger = new Logger(WebhookSignatureMiddleware.name);
  private readonly redis: Redis;
  private readonly ownsRedis: boolean;

  constructor(
    private readonly configService: ConfigService,
    @Optional() redis?: Redis,
  ) {
    if (redis) {
      this.redis = redis;
      this.ownsRedis = false;
    } else {
      this.redis = new Redis(
        this.configService.get<string>('REDIS_URL') ?? 'redis://localhost:6379',
      );
      this.ownsRedis = true;
    }
  }

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    const secretVar = this.resolveSecretVar(req);
    const secret = secretVar
      ? this.configService.get<string>(secretVar)
      : undefined;

    if (!secret) {
      this.logger.warn(
        `Webhook secret ${secretVar ?? '(unknown)'} is not configured; disabling webhook endpoint`,
      );
      res.status(503).json({
        statusCode: 503,
        message: 'Webhook endpoint is not configured',
      });
      return;
    }

    const signature = req.header('x-webhook-signature');
    const nonce = req.header('x-webhook-nonce');

    if (!signature || !nonce) {
      res.status(401).json({
        statusCode: 401,
        message: 'Missing webhook signature or nonce',
      });
      return;
    }

    const rawBody = (req as any).rawBody ?? JSON.stringify(req.body ?? {});
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');

    const sigBuf = Buffer.from(signature, 'utf8');
    const expBuf = Buffer.from(expected, 'utf8');
    const valid =
      sigBuf.length === expBuf.length && timingSafeEqual(sigBuf, expBuf);

    if (!valid) {
      res.status(401).json({
        statusCode: 401,
        message: 'Invalid webhook signature',
      });
      return;
    }

    // Reserve the nonce only after the signature has been verified so a forged
    // request cannot block a legitimate sender's delivery.
    const nonceKey = `webhook:nonce:${nonce}`;
    const reserved = await this.redis.set(
      nonceKey,
      '1',
      'EX',
      300,
      'NX',
    );

    if (!reserved) {
      res.status(409).json({
        statusCode: 409,
        message: 'Replay detected',
      });
      return;
    }

    next();
  }

  private resolveSecretVar(req: Request): string | undefined {
    const path = req.path ?? req.url ?? '';
    if (path.includes('ipfs')) return 'IPFS_WEBHOOK_SECRET';
    if (path.includes('stellar')) return 'STELLAR_WEBHOOK_SECRET';
    if (path.includes('insurance')) return 'INSURANCE_WEBHOOK_SECRET';
    return undefined;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.ownsRedis) {
      await this.redis.quit();
    }
  }
}
