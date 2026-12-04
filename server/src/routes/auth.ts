import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PublicUser } from '../db.js';
import { createRequireSessionHook } from '../middleware/requireUnlocked.js';
import type { AuthService } from '../services/auth.js';

export function registerAuthRoutes(fastify: FastifyInstance, auth: AuthService): void {
  const requireSession = createRequireSessionHook(auth);

  fastify.get('/api/auth/status', async () => {
    return auth.getStatus();
  });

  fastify.post<{
    Body: { userId?: string; pin?: string; lockNonce?: string };
  }>('/api/auth/unlock', async (request, reply) => {
    const body = request.body ?? {};
    const result = auth.unlock({
      userId: body.userId,
      pin: body.pin,
      lockNonce: body.lockNonce,
      ip: request.ip,
    });

    if (!result.ok) {
      return reply.code(result.statusCode).send({
        error: result.error,
        ...(result.remainingAttempts !== undefined
          ? { remainingAttempts: result.remainingAttempts }
          : {}),
        ...(result.retryAfterSec !== undefined
          ? { retryAfterSec: result.retryAfterSec }
          : {}),
        ...(result.lockNonce !== undefined ? { lockNonce: result.lockNonce } : {}),
      });
    }

    return {
      sessionToken: result.sessionToken,
      activeUser: result.activeUser,
    };
  });

  fastify.post(
    '/api/auth/lock',
    { preHandler: requireSession },
    async () => {
      await auth.lock('manual');
      return {
        ok: true,
        locked: true,
        lockNonce: auth.getLockNonce(),
      };
    },
  );

  fastify.post<{
    Body: { currentPin?: string; newPin?: string };
  }>(
    '/api/auth/change-pin',
    { preHandler: requireSession },
    async (request, reply) => {
      const authUser = (request as FastifyRequest & { authUser?: PublicUser }).authUser;
      if (!authUser) {
        return reply.code(401).send({ error: 'Authenticated user required' });
      }

      const body = request.body ?? {};
      const result = auth.changePin({
        userId: authUser.id,
        currentPin: body.currentPin,
        newPin: body.newPin,
      });

      if (!result.ok) {
        return reply.code(result.statusCode).send({ error: result.error });
      }

      return { ok: true };
    },
  );
}
