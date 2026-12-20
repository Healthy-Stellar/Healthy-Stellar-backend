import { Injectable, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerException } from '@nestjs/throttler';
import { THROTTLER_LIMIT, THROTTLER_TTL, THROTTLER_CATEGORY } from './throttler.decorator';
import { PLAN_MULTIPLIERS, TenantSubscriptionPlan } from './throttler.config';
import { Request, Response } from 'express';

/**
 * Per-category rate limits.
 * authenticated / unauthenticated values cover the two auth states.
 * Subscription-plan multipliers (PLAN_MULTIPLIERS) are applied on top.
 */
const CATEGORY_LIMITS: Record<string, { authenticated: number; unauthenticated: number }> = {
  auth:    { authenticated: 5,   unauthenticated: 5   },
  read:    { authenticated: 100, unauthenticated: 50  },
  write:   { authenticated: 20,  unauthenticated: 20  },
  admin:   { authenticated: 50,  unauthenticated: 50  },
  default: { authenticated: 100, unauthenticated: 100 },
};

@Injectable()
export class CustomThrottlerGuard extends ThrottlerGuard {
  constructor(
    protected readonly options: any,
    protected readonly storageService: any,
    protected readonly reflector: Reflector,
  ) {
    super(options, storageService, reflector);
  }

  /**
   * Override canActivate so we control the full request lifecycle.
   * This bypasses the v6 ThrottlerGuard.canActivate which changed the
   * handleRequest signature to receive a requestProps object rather than
   * a plain ExecutionContext.
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (await this.shouldSkip(context)) {
      return true;
    }
    return this.handleRequest(context);
  }

  protected async getTracker(req: Request): Promise<string> {
    const user = (req as any).user;
    if (user) {
      const userId = user.stellarPublicKey || user.userId || user.id;
      if (userId) return `user:${userId}`;
    }
    const apiKey = (req as any).apiKey;
    if (apiKey?.id) return `api_key:${apiKey.id}`;
    return `ip:${this.ipFrom(req)}`;
  }

  /**
   * Resolve the client IP from Express's `req.ip`, which honours the
   * configured `trust proxy` setting. Never parse client-controlled
   * headers such as `X-Forwarded-For` / `X-Real-IP` directly.
   */
  private ipFrom(req: Request): string {
    return req.ip || req.socket?.remoteAddress || 'unknown';
  }

  async handleRequest(context: ExecutionContext): Promise<boolean> {
    const request  = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();
    const handler  = context.getHandler();
    const classRef = context.getClass();

    // 1. Read decorator metadata
    const category      = this.reflector.getAllAndOverride<string>(THROTTLER_CATEGORY, [handler, classRef]) ?? 'default';
    const explicitLimit = this.reflector.getAllAndOverride<number>(THROTTLER_LIMIT,     [handler, classRef]);
    const explicitTtl   = this.reflector.getAllAndOverride<number>(THROTTLER_TTL,       [handler, classRef]);

    // 2. Resolve effective limit — explicit decorator wins, otherwise category × plan multiplier
    const isAuthenticated = !!(request as any).user;
    const categoryLimits  = CATEGORY_LIMITS[category] ?? CATEGORY_LIMITS.default;
    const baseLimit       = isAuthenticated ? categoryLimits.authenticated : categoryLimits.unauthenticated;

    // Resolve the plan only from trusted server-side state (the authenticated
    // user's JWT claim). Never trust client-supplied headers such as
    // `x-tenant-plan`, which a caller could forge to inflate the multiplier.
    const plan: TenantSubscriptionPlan = isAuthenticated
      ? (((request as any).user?.tenantPlan as TenantSubscriptionPlan) ?? 'starter')
      : 'starter';
    const multiplier = PLAN_MULTIPLIERS[plan] ?? 1;

    // 3. Build tenant-aware, per-endpoint Redis key.
    // The tenant is derived only from the authenticated user's
    // organizationId claim — never from client-supplied headers such as
    // `x-tenant-id`, which a caller could rotate to reset the counter.
    const tenantId: string = isAuthenticated
      ? ((request as any).user?.organizationId ?? 'global')
      : 'global';

    const limit = explicitLimit ?? Math.round(baseLimit * multiplier);
    const ttl   = explicitTtl ?? 60_000;
    const blockDuration = ttl;

    const controllerName = classRef.name;
    const methodName     = handler.name;
    const tracker        = await this.getTracker(request);
    const key            = `throttle:${category}:${tenantId}:${controllerName}:${methodName}:${tracker}`;

    // 4. Increment counter and compute headers (throttler v6 five-argument signature)
    const { totalHits, timeToExpire } = await this.storageService.increment(
      key,
      ttl,
      limit,
      blockDuration,
      'default',
    );
    const remaining  = Math.max(0, limit - totalHits);
    const resetTime  = Math.ceil(Date.now() / 1000) + Math.ceil(timeToExpire / 1000);

    response.setHeader('X-RateLimit-Limit',     limit);
    response.setHeader('X-RateLimit-Remaining', remaining);
    response.setHeader('X-RateLimit-Reset',     resetTime);
    response.setHeader('X-RateLimit-Category',  category);

    // 5. Enforce limit
    if (totalHits > limit) {
      const retryAfter = Math.ceil(timeToExpire / 1000);
      response.setHeader('Retry-After', retryAfter);
      throw new ThrottlerException(
        `Rate limit exceeded for ${category} endpoints. Retry after ${retryAfter}s.`,
      );
    }

    return true;
  }
}
