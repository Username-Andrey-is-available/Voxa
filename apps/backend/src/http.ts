import express from "express";
import rateLimit from "express-rate-limit";
import {
  createChannelSchema,
  createWorkspaceSchema,
  loginSchema,
  readChannelSchema,
  registerSchema,
  sendMessageSchema
} from "@voxa/shared";
import { ZodError } from "zod";

import {
  ServiceError,
  buildIceServers,
  createChannel,
  createMessage,
  createWorkspace,
  getCurrentUser,
  getWorkspaceDetails,
  listChannelMessages,
  listWorkspacesForUser,
  loginUser,
  markChannelRead,
  registerUser
} from "./services.js";
import { requireAuth } from "./security.js";
import type { AppContext } from "./server.js";

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many authentication requests. Try again later." }
});

const messageLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Message rate limit exceeded. Slow down." }
});

const asyncRoute =
  (
    handler: (
      req: express.Request,
      res: express.Response
    ) => Promise<void | express.Response>
  ) =>
  (req: express.Request, res: express.Response, next: express.NextFunction) => {
    Promise.resolve(handler(req, res)).catch(next);
  };

export function createHttpRouter(ctx: AppContext) {
  const router = express.Router();

  router.get(
    "/health",
    asyncRoute(async (_req, res) => {
      const [databaseOk, redisOk] = await Promise.all([
        ctx.prisma.$queryRaw`SELECT 1`,
        ctx.state.healthcheck()
      ]);

      res.json({
        status: "ok",
        database: Boolean(databaseOk),
        redis: redisOk,
        stateStore: ctx.state.mode
      });
    })
  );

  router.post(
    "/api/auth/register",
    authLimiter,
    asyncRoute(async (req, res) => {
      const payload = registerSchema.parse(req.body);
      const result = await registerUser(ctx, payload, {
        ipAddress: req.ip,
        userAgent: req.headers["user-agent"]
      });

      res.status(201).json(result);
    })
  );

  router.post(
    "/api/auth/login",
    authLimiter,
    asyncRoute(async (req, res) => {
      const payload = loginSchema.parse(req.body);
      const result = await loginUser(ctx, payload, {
        ipAddress: req.ip,
        userAgent: req.headers["user-agent"]
      });

      res.json(result);
    })
  );

  router.get(
    "/api/auth/me",
    requireAuth,
    asyncRoute(async (req, res) => {
      res.json(await getCurrentUser(ctx, req.auth!.sub));
    })
  );

  router.get(
    "/api/workspaces",
    requireAuth,
    asyncRoute(async (req, res) => {
      res.json(await listWorkspacesForUser(ctx, req.auth!.sub));
    })
  );

  router.post(
    "/api/workspaces",
    requireAuth,
    asyncRoute(async (req, res) => {
      const payload = createWorkspaceSchema.parse(req.body);
      const result = await createWorkspace(ctx, req.auth!.sub, payload);
      res.status(201).json(result);
    })
  );

  router.get(
    "/api/workspaces/:workspaceId",
    requireAuth,
    asyncRoute(async (req, res) => {
      const workspaceId = String(req.params.workspaceId);
      const result = await getWorkspaceDetails(ctx, workspaceId, req.auth!.sub);
      res.json(result);
    })
  );

  router.post(
    "/api/workspaces/:workspaceId/channels",
    requireAuth,
    asyncRoute(async (req, res) => {
      const workspaceId = String(req.params.workspaceId);
      const payload = createChannelSchema.parse(req.body);
      const result = await createChannel(ctx, workspaceId, req.auth!.sub, payload);
      res.status(201).json(result);
    })
  );

  router.get(
    "/api/channels/:channelId/messages",
    requireAuth,
    asyncRoute(async (req, res) => {
      const channelId = String(req.params.channelId);
      const take = Number(req.query.take ?? 50);
      res.json(await listChannelMessages(ctx, channelId, req.auth!.sub, take));
    })
  );

  router.post(
    "/api/channels/:channelId/read",
    requireAuth,
    asyncRoute(async (req, res) => {
      const channelId = String(req.params.channelId);
      readChannelSchema.parse({ channelId });
      await markChannelRead(ctx, channelId, req.auth!.sub);
      res.status(204).send();
    })
  );

  router.get(
    "/api/webrtc/ice-servers",
    requireAuth,
    asyncRoute(async (req, res) => {
      res.json(buildIceServers(ctx.config, req.auth!.sub));
    })
  );

  router.post(
    "/api/messages/channels/:channelId",
    requireAuth,
    messageLimiter,
    asyncRoute(async (req, res) => {
      const channelId = String(req.params.channelId);
      const payload = sendMessageSchema.parse(req.body);
      const message = await createMessage(ctx, channelId, req.auth!.sub, payload);

      ctx.io?.to(`channel:${message.channelId}`).emit("chat:message-created", message);
      res.status(201).json(message);
    })
  );

  router.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (error instanceof ServiceError) {
        res.status(error.statusCode).json({ message: error.message });
        return;
      }

      if (error instanceof ZodError) {
        res.status(400).json({
          message: "Validation failed",
          details: error.flatten().fieldErrors
        });
        return;
      }

      ctx.logger.error({ error }, "Unhandled HTTP error");
      res.status(500).json({ message: "Internal server error" });
    }
  );

  return router;
}
