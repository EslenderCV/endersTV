import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PublicUser } from '../db.js';
import type { AuthService } from '../services/auth.js';

export function extractBearerToken(authHeader?: string): string | undefined {
  if (!authHeader) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() || undefined;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createRequireUnlockedHook(auth: AuthService) {
  return async function requireUnlocked(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    if (auth.isLocked()) {
      await reply.code(423).send({
        error: 'TV is locked',
        locked: true,
        lockNonce: auth.getLockNonce(),
      });
      return;
    }

    const token = extractBearerToken(request.headers.authorization);
    if (MUTATING_METHODS.has(request.method.toUpperCase())) {
      const user = auth.verifySessionToken(token);
      if (!user) {
        await reply.code(401).send({
          error: 'Valid Bearer sessionToken required',
          locked: false,
        });
        return;
      }
    }

    auth.touchActivity();
  };
}

export function createRequireSessionHook(auth: AuthService) {
  return async function requireSession(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    if (auth.isLocked()) {
      await reply.code(423).send({
        error: 'TV is locked',
        locked: true,
        lockNonce: auth.getLockNonce(),
      });
      return;
    }

    const token = extractBearerToken(request.headers.authorization);
    const user: PublicUser | null = auth.verifySessionToken(token);
    if (!user) {
      await reply.code(401).send({
        error: 'Valid Bearer sessionToken required',
      });
      return;
    }

    (request as FastifyRequest & { authUser?: PublicUser }).authUser = user;
  };
}
