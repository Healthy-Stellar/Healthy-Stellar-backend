import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import * as http from 'http';
import * as crypto from 'crypto';
import * as request from 'supertest';
import { OidcModule } from './oidc.module';
import { OidcService } from './oidc.service';
import { OidcIdentity } from './oidc-identity.entity';
import { User } from '../users/user.entity';

/**
 * Lightweight mock OIDC IdP.
 *
 * Implements just enough of the OpenID Connect discovery + token + JWKS
 * endpoints for the hospital SSO flow to complete end-to-end.
 */
interface MockIdp {
  url: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  lastAuthorizeQuery: Record<string, string> | null;
  close: () => Promise<void>;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function startMockIdp(): Promise<MockIdp> {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });

  const publicJwk = publicKey.export({ format: 'jwk' }) as Record<string, any>;
  const kid = 'mock-idp-key-1';

  const clientId = 'hospital-client';
  const clientSecret = 'hospital-secret';

  const state: { lastAuthorizeQuery: Record<string, string> | null } = {
    lastAuthorizeQuery: null,
  };

  // Map of authorization code -> { nonce, subject, email }
  const codes = new Map<string, { nonce: string; sub: string; email: string }>();

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', 'http://localhost');
    const pathname = parsed.pathname;

    const sendJson = (status: number, body: unknown) => {
      const payload = JSON.stringify(body);
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      });
      res.end(payload);
    };

    if (pathname === '/.well-known/openid-configuration') {
      const issuer = `http://127.0.0.1:${(server.address() as any).port}`;
      return sendJson(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid', 'profile', 'email'],
        token_endpoint_auth_methods_supported: [
          'client_secret_basic',
          'client_secret_post',
        ],
        code_challenge_methods_supported: ['S256'],
      });
    }

    if (pathname === '/jwks') {
      return sendJson(200, {
        keys: [
          {
            kty: 'RSA',
            kid,
            use: 'sig',
            alg: 'RS256',
            n: publicJwk.n,
            e: publicJwk.e,
          },
        ],
      });
    }

    if (pathname === '/authorize') {
      const query: Record<string, string> = {};
      parsed.searchParams.forEach((value, key) => {
        query[key] = value;
      });
      state.lastAuthorizeQuery = query;

      // Issue an authorization code bound to the nonce.
      const code = base64url(crypto.randomBytes(16));
      codes.set(code, {
        nonce: query.nonce || '',
        sub: 'hospital-user-123',
        email: 'doctor@hospital.org',
      });

      const redirectUri = query.redirect_uri || '';
      const location = `${redirectUri}?code=${encodeURIComponent(
        code,
      )}&state=${encodeURIComponent(query.state || '')}`;
      res.writeHead(302, { Location: location });
      return res.end();
    }

    if (pathname === '/token' && req.method === 'POST') {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const params = new URLSearchParams(raw);
        const code = params.get('code') || '';
        const entry = codes.get(code);
        if (!entry) {
          return sendJson(400, {
            error: 'invalid_grant',
            error_description: 'unknown code',
          });
        }
        codes.delete(code);

        const issuer = `http://127.0.0.1:${(server.address() as any).port}`;
        const now = Math.floor(Date.now() / 1000);

        const header = base64url(
          JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }),
        );
        const payload = base64url(
          JSON.stringify({
            iss: issuer,
            aud: clientId,
            sub: entry.sub,
            email: entry.email,
            nonce: entry.nonce,
            iat: now,
            exp: now + 3600,
          }),
        );
        const signingInput = `${header}.${payload}`;
        const signature = base64url(
          crypto.sign('RSA-SHA256', Buffer.from(signingInput), privateKey),
        );
        const idToken = `${signingInput}.${signature}`;

        return sendJson(200, {
          access_token: base64url(crypto.randomBytes(16)),
          token_type: 'Bearer',
          expires_in: 3600,
          id_token: idToken,
        });
      });
      return;
    }

    if (pathname === '/userinfo') {
      return sendJson(200, {
        sub: 'hospital-user-123',
        email: 'doctor@hospital.org',
      });
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as any).port;
  const url = `http://127.0.0.1:${port}`;

  return {
    url,
    issuer: url,
    clientId,
    clientSecret,
    get lastAuthorizeQuery() {
      return state.lastAuthorizeQuery;
    },
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe('OIDC hospital SSO (e2e)', () => {
  let app: INestApplication;
  let idp: MockIdp;
  let jwtService: JwtService;

  const users: User[] = [];
  const identities: OidcIdentity[] = [];

  const userRepository = {
    findOne: jest.fn(async (opts: any) => {
      const where = opts?.where || {};
      return (
        users.find((u) => {
          if (where.email && u.email !== where.email) return false;
          if (where.id && u.id !== where.id) return false;
          return true;
        }) || null
      );
    }),
    create: jest.fn((data: Partial<User>) => ({ ...data })),
    save: jest.fn(async (user: User) => {
      if (!user.id) {
        user.id = `user-${users.length + 1}`;
        users.push(user);
      } else {
        const idx = users.findIndex((u) => u.id === user.id);
        if (idx >= 0) users[idx] = user;
        else users.push(user);
      }
      return user;
    }),
  };

  const identityRepository = {
    findOne: jest.fn(async (opts: any) => {
      const where = opts?.where || {};
      return (
        identities.find((i) => {
          if (where.provider && i.provider !== where.provider) return false;
          if (where.subject && i.subject !== where.subject) return false;
          if (where.userId && i.userId !== where.userId) return false;
          return true;
        }) || null
      );
    }),
    create: jest.fn((data: Partial<OidcIdentity>) => ({ ...data })),
    save: jest.fn(async (identity: OidcIdentity) => {
      if (!identity.id) {
        identity.id = `identity-${identities.length + 1}`;
        identities.push(identity);
      } else {
        const idx = identities.findIndex((i) => i.id === identity.id);
        if (idx >= 0) identities[idx] = identity;
        else identities.push(identity);
      }
      return identity;
    }),
    delete: jest.fn(async () => ({ affected: 1 })),
  };

  beforeAll(async () => {
    idp = await startMockIdp();

    process.env.OIDC_PROVIDERS = JSON.stringify({
      hospital: {
        issuer: idp.issuer,
        clientId: idp.clientId,
        clientSecret: idp.clientSecret,
        redirectUri: 'http://localhost:3000/auth/oidc/hospital/callback',
        scopes: 'openid profile email',
      },
    });
    process.env.OIDC_FRONTEND_REDIRECT_URL = 'http://localhost:3000/dashboard';

    const moduleRef = await Test.createTestingModule({
      imports: [OidcModule],
    })
      .overrideProvider(getRepositoryToken(User))
      .useValue(userRepository)
      .overrideProvider(getRepositoryToken(OidcIdentity))
      .useValue(identityRepository)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    jwtService = moduleRef.get(JwtService);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (idp) await idp.close();
    delete process.env.OIDC_PROVIDERS;
    delete process.env.OIDC_FRONTEND_REDIRECT_URL;
  });

  beforeEach(() => {
    users.length = 0;
    identities.length = 0;
    jest.clearAllMocks();
  });

  it('completes the full hospital SSO flow: redirect -> callback -> exchange -> JWT', async () => {
    // 1. Login redirect
    const loginRes = await request(app.getHttpServer())
      .get('/auth/oidc/hospital')
      .query({ redirectTo: '/dashboard' })
      .expect(302);

    const authorizeLocation = loginRes.headers.location as string;
    expect(authorizeLocation).toBeDefined();
    expect(authorizeLocation.startsWith(`${idp.issuer}/authorize`)).toBe(true);

    const authorizeUrl = new URL(authorizeLocation);
    expect(authorizeUrl.searchParams.get('response_type')).toBe('code');
    expect(authorizeUrl.searchParams.get('client_id')).toBe(idp.clientId);
    expect(authorizeUrl.searchParams.get('state')).toBeTruthy();
    expect(authorizeUrl.searchParams.get('nonce')).toBeTruthy();
    expect(authorizeUrl.searchParams.get('code_challenge')).toBeTruthy();
    expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');

    const state = authorizeUrl.searchParams.get('state') as string;
    const nonce = authorizeUrl.searchParams.get('nonce') as string;
    const codeChallenge = authorizeUrl.searchParams.get(
      'code_challenge',
    ) as string;

    // 2. Simulate the IdP redirect back to the callback endpoint.
    //    The mock IdP's /authorize endpoint issues a code bound to the nonce.
    const idpAuthorizeRes = await fetch(authorizeLocation, {
      redirect: 'manual',
    });
    expect(idpAuthorizeRes.status).toBe(302);
    const callbackLocation = idpAuthorizeRes.headers.get('location') as string;
    expect(callbackLocation).toBeTruthy();

    const callbackUrl = new URL(callbackLocation);
    const code = callbackUrl.searchParams.get('code') as string;
    expect(code).toBeTruthy();
    expect(callbackUrl.searchParams.get('state')).toBe(state);

    // Verify the IdP received the PKCE challenge and nonce.
    expect(idp.lastAuthorizeQuery?.code_challenge).toBe(codeChallenge);
    expect(idp.lastAuthorizeQuery?.nonce).toBe(nonce);

    // 3. Callback: validate state, exchange code, verify ID token, redirect.
    const callbackRes = await request(app.getHttpServer())
      .get('/auth/oidc/hospital/callback')
      .query({ code, state })
      .expect(302);

    const frontendLocation = callbackRes.headers.location as string;
    expect(frontendLocation).toBeDefined();

    const frontendUrl = new URL(frontendLocation);
    expect(frontendUrl.origin + frontendUrl.pathname).toBe(
      'http://localhost:3000/dashboard',
    );
    const oidcCode = frontendUrl.searchParams.get('oidc_code');
    expect(oidcCode).toBeTruthy();

    // 4. Exchange the one-time code for a JWT.
    const exchangeRes = await request(app.getHttpServer())
      .post('/auth/oidc/exchange')
      .send({ code: oidcCode })
      .expect(201);

    const accessToken = exchangeRes.body.accessToken as string;
    expect(accessToken).toBeTruthy();

    const payload = jwtService.verify(accessToken) as Record<string, any>;
    expect(payload.sub).toBeTruthy();
    expect(payload.email).toBe('doctor@hospital.org');
    expect(payload.oidcProvider).toBe('hospital');
    expect(payload.stellarPublicKey).toBeDefined();

    // The user should have been persisted with the linked identity.
    expect(users.length).toBe(1);
    expect(users[0].email).toBe('doctor@hospital.org');
    expect(identities.length).toBe(1);
    expect(identities[0].provider).toBe('hospital');
    expect(identities[0].subject).toBe('hospital-user-123');
  });

  it('rejects an invalid state on the callback with 401', async () => {
    await request(app.getHttpServer())
      .get('/auth/oidc/hospital/callback')
      .query({ code: 'some-code', state: 'not-a-valid-state' })
      .expect(401);
  });

  it('rejects a replayed/expired state on the callback with 401', async () => {
    const loginRes = await request(app.getHttpServer())
      .get('/auth/oidc/hospital')
      .query({ redirectTo: '/dashboard' })
      .expect(302);

    const authorizeUrl = new URL(loginRes.headers.location as string);
    const state = authorizeUrl.searchParams.get('state') as string;

    const idpAuthorizeRes = await fetch(loginRes.headers.location as string, {
      redirect: 'manual',
    });
    const callbackLocation = idpAuthorizeRes.headers.get('location') as string;
    const code = new URL(callbackLocation).searchParams.get('code') as string;

    // First callback succeeds.
    await request(app.getHttpServer())
      .get('/auth/oidc/hospital/callback')
      .query({ code, state })
      .expect(302);

    // Replaying the same state must fail.
    await request(app.getHttpServer())
      .get('/auth/oidc/hospital/callback')
      .query({ code, state })
      .expect(401);
  });

  it('rejects an unknown provider with 404/400', async () => {
    const res = await request(app.getHttpServer()).get(
      '/auth/oidc/unknown-provider',
    );
    expect([400, 404]).toContain(res.status);
  });

  it('rejects an invalid exchange code with 401/400', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/oidc/exchange')
      .send({ code: 'does-not-exist' });
    expect([400, 401]).toContain(res.status);
  });
});