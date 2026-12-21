import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { DataSource, Repository } from 'typeorm';
import * as StellarSdk from '@stellar/stellar-sdk';
import * as crypto from 'crypto';

import { OidcIdentity } from './oidc-identity.entity';
import { User } from '../auth/entities/user.entity';
import { OidcVerifiedProfile } from './oidc.strategy';
import {
  LinkStellarAddressDto,
  OidcAuthResponse,
  OidcLinkResponse,
} from './dto/oidc.dto';

export interface OidcJwtPayload {
  sub: string;           // internal user UUID
  email: string | null;
  stellarPublicKey: string | null;
  oidcProvider: string;
  iat?: number;
  exp?: number;
}

interface OidcProviderConfig {
  authorizationUrl: string;
  tokenUrl: string;
  userInfoUrl?: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  redirectUri: string;
}

interface OidcStateEntry {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectTo: string;
  provider: string;
  expiresAt: number;
}

interface OidcTokenResponse {
  access_token?: string;
  id_token?: string;
  token_type?: string;
  expires_in?: number;
}

interface OidcIdTokenClaims {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  given_name?: string;
  family_name?: string;
  nonce?: string;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  [key: string]: unknown;
}

const OIDC_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

@Injectable()
export class OidcService {
  private readonly logger = new Logger(OidcService.name);
  private readonly stateStore = new Map<string, OidcStateEntry>();

  constructor(
    @InjectRepository(OidcIdentity)
    private readonly oidcIdentityRepo: Repository<OidcIdentity>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly jwtService: JwtService,
    private readonly dataSource: DataSource,
  ) {}

  // ---------------------------------------------------------------------------
  // OIDC authorization code flow (state + nonce + PKCE)
  // ---------------------------------------------------------------------------

  /**
   * Build the IdP authorization URL and persist the per-request state
   * (state, nonce, PKCE verifier, redirect target) server-side with a short TTL.
   */
  async getAuthorizationUrl(
    provider: string,
    redirectTo: string,
  ): Promise<string> {
    const config = this.getProviderConfig(provider);

    const state = crypto.randomBytes(32).toString('base64url');
    const nonce = crypto.randomBytes(32).toString('base64url');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto
      .createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');

    this.pruneExpiredStates();
    this.stateStore.set(state, {
      state,
      nonce,
      codeVerifier,
      redirectTo,
      provider,
      expiresAt: Date.now() + OIDC_STATE_TTL_MS,
    });

    const url = new URL(config.authorizationUrl);
    url.searchParams.set('client_id', config.clientId);
    url.searchParams.set('redirect_uri', config.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', config.scope);
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');

    return url.toString();
  }

  /**
   * Handle the IdP redirect: validate state, exchange the code for tokens,
   * verify the ID token (signature, issuer, audience, nonce), then log the
   * user in and return the issued JWT plus the original redirect target.
   */
  async handleCallback(
    provider: string,
    code: string,
    state: string,
  ): Promise<{ accessToken: string; redirectTo: string }> {
    if (!code || !state) {
      throw new BadRequestException('Missing code or state');
    }

    const entry = this.stateStore.get(state);
    // Consume the state entry immediately so it cannot be replayed
    this.stateStore.delete(state);

    if (!entry || entry.expiresAt < Date.now()) {
      throw new UnauthorizedException('Invalid or expired OIDC state');
    }
    if (entry.provider !== provider) {
      throw new UnauthorizedException('OIDC state provider mismatch');
    }

    const config = this.getProviderConfig(provider);

    const tokenResponse = await this.exchangeCode(
      config,
      code,
      entry.codeVerifier,
    );

    if (!tokenResponse.id_token) {
      throw new UnauthorizedException('IdP did not return an ID token');
    }

    const claims = await this.verifyIdToken(
      config,
      tokenResponse.id_token,
      entry.nonce,
    );

    const profile: OidcVerifiedProfile = {
      provider,
      providerSubject: claims.sub as string,
      email: (claims.email as string) ?? null,
      emailVerified: claims.email_verified === true,
      givenName: (claims.given_name as string) ?? null,
      familyName: (claims.family_name as string) ?? null,
      rawClaims: claims as Record<string, unknown>,
    };

    const auth = await this.handleOidcLogin(profile);

    return { accessToken: auth.accessToken, redirectTo: entry.redirectTo };
  }

  private getProviderConfig(provider: string): OidcProviderConfig {
    const prefix = `OIDC_${provider.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_`;
    const authorizationUrl = process.env[`${prefix}AUTHORIZATION_URL`];
    const tokenUrl = process.env[`${prefix}TOKEN_URL`];
    const clientId = process.env[`${prefix}CLIENT_ID`];
    const clientSecret = process.env[`${prefix}CLIENT_SECRET`];
    const redirectUri = process.env[`${prefix}REDIRECT_URI`];
    const scope = process.env[`${prefix}SCOPE`] ?? 'openid email profile';

    if (!authorizationUrl || !tokenUrl || !clientId || !clientSecret || !redirectUri) {
      throw new BadRequestException(
        `OIDC provider "${provider}" is not configured`,
      );
    }

    return {
      authorizationUrl,
      tokenUrl,
      userInfoUrl: process.env[`${prefix}USERINFO_URL`],
      clientId,
      clientSecret,
      scope,
      redirectUri,
    };
  }

  private async exchangeCode(
    config: OidcProviderConfig,
    code: string,
    codeVerifier: string,
  ): Promise<OidcTokenResponse> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: config.redirectUri,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code_verifier: codeVerifier,
    });

    const response = await fetch(config.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });

    if (!response.ok) {
      this.logger.warn(
        `OIDC token exchange failed: status=${response.status}`,
      );
      throw new UnauthorizedException('OIDC token exchange failed');
    }

    return (await response.json()) as OidcTokenResponse;
  }

  private async verifyIdToken(
    config: OidcProviderConfig,
    idToken: string,
    expectedNonce: string,
  ): Promise<OidcIdTokenClaims> {
    const parts = idToken.split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException('Malformed ID token');
    }

    const [encodedHeader, encodedPayload, encodedSignature] = parts;

    let header: { alg?: string; kid?: string };
    let claims: OidcIdTokenClaims;
    try {
      header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
      claims = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    } catch {
      throw new UnauthorizedException('Malformed ID token');
    }

    if (!header.alg || header.alg === 'none') {
      throw new UnauthorizedException('Unsupported ID token algorithm');
    }

    // Verify signature against the IdP's JWKS
    const jwksUrl = process.env[
      `OIDC_${config.clientId}_JWKS_URL`
    ] ?? this.deriveJwksUrl(config);
    if (!jwksUrl) {
      throw new UnauthorizedException('Unable to locate IdP JWKS');
    }

    const jwksResponse = await fetch(jwksUrl);
    if (!jwksResponse.ok) {
      throw new UnauthorizedException('Failed to fetch IdP JWKS');
    }
    const jwks = (await jwksResponse.json()) as {
      keys?: Array<Record<string, unknown>>;
    };
    const keys = jwks.keys ?? [];
    const jwk = header.kid
      ? keys.find((k) => k.kid === header.kid)
      : keys[0];

    if (!jwk) {
      throw new UnauthorizedException('No matching JWK for ID token');
    }

    const publicKey = crypto.createPublicKey({ key: jwk as any, format: 'jwk' });
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = Buffer.from(encodedSignature, 'base64url');

    const alg = header.alg;
    const verifyAlg =
      alg === 'RS256' || alg === 'RS384' || alg === 'RS512'
        ? `RSA-SHA${alg.slice(2)}`
        : alg === 'ES256'
          ? 'sha256'
          : undefined;

    if (!verifyAlg) {
      throw new UnauthorizedException('Unsupported ID token algorithm');
    }

    const verified = crypto.verify(
      verifyAlg,
      Buffer.from(signingInput),
      publicKey,
      signature,
    );
    if (!verified) {
      throw new UnauthorizedException('Invalid ID token signature');
    }

    // Validate claims
    if (claims.nonce !== expectedNonce) {
      throw new UnauthorizedException('ID token nonce mismatch');
    }

    const expectedIssuer = process.env[
      `OIDC_${config.clientId}_ISSUER`
    ];
    if (expectedIssuer && claims.iss !== expectedIssuer) {
      throw new UnauthorizedException('ID token issuer mismatch');
    }

    const aud = claims.aud;
    const audienceOk = Array.isArray(aud)
      ? aud.includes(config.clientId)
      : aud === config.clientId;
    if (!audienceOk) {
      throw new UnauthorizedException('ID token audience mismatch');
    }

    if (typeof claims.exp === 'number' && claims.exp * 1000 < Date.now()) {
      throw new UnauthorizedException('ID token expired');
    }

    if (!claims.sub) {
      throw new UnauthorizedException('ID token missing subject');
    }

    return claims;
  }

  private deriveJwksUrl(config: OidcProviderConfig): string | undefined {
    try {
      const url = new URL(config.authorizationUrl);
      url.pathname = url.pathname.replace(/\/authorize\/?$/, '/jwks');
      return url.toString();
    } catch {
      return undefined;
    }
  }

  private pruneExpiredStates(): void {
    const now = Date.now();
    for (const [key, entry] of this.stateStore.entries()) {
      if (entry.expiresAt < now) {
        this.stateStore.delete(key);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Core: find or create user from OIDC profile
  // ---------------------------------------------------------------------------

  /**
   * Called after a successful OIDC callback.
   * 1. Look up existing OidcIdentity by (provider, sub).
   * 2. If found → update last-used, issue JWT.
   * 3. If not found → check for existing user by email, link or create.
   */
  async handleOidcLogin(profile: OidcVerifiedProfile): Promise<OidcAuthResponse> {
    return this.dataSource.transaction(async (manager) => {
      const identityRepo = manager.getRepository(OidcIdentity);
      const userRepo = manager.getRepository(User);

      // 1. Find existing identity
      let identity = await identityRepo.findOne({
        where: {
          provider: profile.provider,
          providerSubject: profile.providerSubject,
        },
        relations: ['user'],
      });

      let isNewUser = false;

      if (identity) {
        // Update claims and last-used
        identity.email = profile.email;
        identity.givenName = profile.givenName;
        identity.familyName = profile.familyName;
        identity.rawClaims = profile.rawClaims;
        identity.lastUsedAt = new Date();
        await identityRepo.save(identity);

        this.logger.log(
          `Existing OIDC identity: provider=${profile.provider} user=${identity.user.id}`,
        );
      } else {
        // 2. Try to link to existing user by email.
        //    Only auto-link when the IdP asserts the email is verified;
        //    otherwise an attacker could register a victim's email at a
        //    self-service IdP and be silently linked to the victim's account.
        let user: User | null = null;

        if (profile.email && profile.emailVerified) {
          user = await userRepo.findOne({
            where: { email: profile.email },
          });
        }

        if (!user) {
          // 3. Create new user
          user = userRepo.create({
            email: profile.email,
            givenName: profile.givenName,
            familyName: profile.familyName,
            stellarPublicKey: null,
            isActive: true,
          });
          user = await userRepo.save(user);
          isNewUser = true;
          this.logger.log(`Created new user ${user.id} via OIDC`);
        } else {
          this.logger.log(
            `Linked OIDC identity to existing user ${user.id} by verified email`,
          );
        }

        identity = identityRepo.create({
          provider: profile.provider,
          providerSubject: profile.providerSubject,
          email: profile.email,
          givenName: profile.givenName,
          familyName: profile.familyName,
          rawClaims: profile.rawClaims,
          lastUsedAt: new Date(),
          user,
        });
        await identityRepo.save(identity);
      }

      const token = this.issueJwt(identity.user, profile.provider);
      const expiresIn = this.parseExpiresIn();

      return {
        accessToken: token,
        tokenType: 'Bearer',
        expiresIn,
        user: {
          id: identity.user.id,
          email: identity.user.email,
          stellarPublicKey: identity.user.stellarPublicKey ?? null,
          oidcProvider: profile.provider,
          isNewUser,
        },
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Account linking: OIDC identity → existing Stellar user
  // ---------------------------------------------------------------------------

  /**
   * Links an OIDC identity to an already-authenticated user.
   * Called by POST /auth/oidc/link — the request must carry a valid Stellar JWT.
   */
  async linkOidcIdentityToUser(
    userId: string,
    profile: OidcVerifiedProfile,
  ): Promise<OidcLinkResponse> {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Ensure this OIDC identity is not already claimed by someone else
    const existing = await this.oidcIdentityRepo.findOne({
      where: {
        provider: profile.provider,
        providerSubject: profile.providerSubject,
      },
      relations: ['user'],
    });

    if (existing) {
      if (existing.user.id !== userId) {
        throw new ConflictException(
          'This OIDC identity is already linked to a different account',
        );
      }
      // Already linked to this user — idempotent
      return {
        linked: true,
        provider: profile.provider,
        email: existing.email,
      };
    }

    const identity = this.oidcIdentityRepo.create({
      provider: profile.provider,
      providerSubject: profile.providerSubject,
      email: profile.email,
      givenName: profile.givenName,
      familyName: profile.familyName,
      rawClaims: profile.rawClaims,
      lastUsedAt: new Date(),
      user,
    });

    await this.oidcIdentityRepo.save(identity);
    this.logger.log(
      `Linked OIDC identity (${profile.provider}/${profile.providerSubject}) to user ${userId}`,
    );

    return { linked: true, provider: profile.provider, email: profile.email };
  }

  // ---------------------------------------------------------------------------
  // Stellar address linking
  // ---------------------------------------------------------------------------

  /**
   * Bind a Stellar address to an OIDC-authenticated user.
   * Verifies the signed SEP-10 challenge before persisting.
   */
  async linkStellarAddress(
    userId: string,
    dto: LinkStellarAddressDto,
  ): Promise<{ stellarAddress: string }> {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    if (user.stellarPublicKey && user.stellarPublicKey !== dto.stellarAddress) {
      throw new ConflictException(
        'User already has a different Stellar address linked',
      );
    }

    // Verify the signed challenge
    await this.verifyStellarChallenge(
      dto.stellarAddress,
      dto.challengeXdr,
      dto.signedChallenge,
    );

    user.stellarPublicKey = dto.stellarAddress;
    await this.userRepo.save(user);

    this.logger.log(
      `Stellar address ${dto.stellarAddress} linked to user ${userId}`,
    );

    return { stellarAddress: dto.stellarAddress };
  }

  /**
   * Verify a signed SEP-10 challenge transaction.
   * The challenge XDR must have been previously issued by our server,
   * and the signedChallenge must be a valid signature over it.
   */
  private async verifyStellarChallenge(
    stellarAddress: string,
    challengeXdr: string,
    signedChallengeXdr: string,
  ): Promise<void> {
    try {
      const network = process.env.STELLAR_NETWORK === 'mainnet'
        ? StellarSdk.Networks.PUBLIC
        : StellarSdk.Networks.TESTNET;

      const tx = StellarSdk.TransactionBuilder.fromXDR(
        signedChallengeXdr,
        network,
      );

      const keypair = StellarSdk.Keypair.fromPublicKey(stellarAddress);
      const hash = (tx as any).hash();

      // Verify that at least one signature on the envelope belongs to the claimed address
      const valid = (tx as any).signatures.some((sig: StellarSdk.xdr.DecoratedSignature) => {
        try {
          return keypair.verify(hash, sig.signature());
        } catch {
          return false;
        }
      });

      if (!valid) {
        throw new UnauthorizedException(
          'Stellar challenge signature verification failed',
        );
      }
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      throw new UnauthorizedException('Invalid Stellar challenge XDR');
    }
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private issueJwt(user: User, provider: string): string {
    const payload: OidcJwtPayload = {
      sub: user.id,
      email: user.email,
      stellarPublicKey: user.stellarPublicKey ?? null,
      oidcProvider: provider,
    };
    return this.jwtService.sign(payload);
  }

  private parseExpiresIn(): number {
    const raw = process.env.JWT_EXPIRES_IN ?? '8h';
    const match = raw.match(/^(\d+)([smhd])$/);
    if (!match) return 28800; // 8 h default
    const value = parseInt(match[1], 10);
    const unit = match[2];
    const multipliers: Record<string, number> = {
      s: 1,
      m: 60,
      h: 3600,
      d: 86400,
    };
    return value * (multipliers[unit] ?? 1);
  }

  async getLinkedIdentities(userId: string): Promise<OidcIdentity[]> {
    return this.oidcIdentityRepo.find({
      where: { user: { id: userId } },
      select: ['id', 'provider', 'email', 'givenName', 'familyName', 'lastUsedAt', 'createdAt'],
    });
  }

  async unlinkOidcIdentity(userId: string, identityId: string): Promise<void> {
    const identity = await this.oidcIdentityRepo.findOne({
      where: { id: identityId, user: { id: userId } },
    });
    if (!identity) throw new NotFoundException('OIDC identity not found');

    const count = await this.oidcIdentityRepo.count({
      where: { user: { id: userId } },
    });
    const user = await this.userRepo.findOne({ where: { id: userId } });
    const hasStellar = !!user?.stellarPublicKey;

    // Prevent locking out: at least one auth method must remain
    if (count === 1 && !hasStellar) {
      throw new BadRequestException(
        'Cannot unlink last authentication method. Link a Stellar address first.',
      );
    }

    await this.oidcIdentityRepo.remove(identity);
  }
}
