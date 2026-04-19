import { createServer } from "node:http";

import type { PrismaClient } from "@prisma/client";
import type { Server as SocketServer } from "socket.io";
import pino from "pino";

import { createApp } from "./app.js";
import { config } from "./config.js";
import { prisma } from "./prisma.js";
import { attachRealtimeServer } from "./realtime.js";
import {
  type AppServicesContext,
  defaultParticipantState
} from "./services.js";
import {
  createEphemeralStateStore,
  type EphemeralStateStore
} from "./state.js";
import { hashPassword, signAccessToken, verifyPassword } from "./security.js";

export interface AppContext extends AppServicesContext {
  config: typeof config;
  logger: pino.Logger;
  prisma: PrismaClient;
  state: EphemeralStateStore;
  io: SocketServer | null;
}

const logger = pino({
  level: config.NODE_ENV === "production" ? "info" : "debug"
});

const state = createEphemeralStateStore(config.REDIS_URL);

export const appContext: AppContext = {
  config,
  logger,
  prisma,
  state,
  hashPassword,
  verifyPassword,
  signAccessToken,
  io: null
};

const app = createApp(appContext);
const httpServer = createServer(app);

attachRealtimeServer(httpServer, appContext);

httpServer.listen(config.PORT, () => {
  logger.info(
    {
      port: config.PORT,
      stateStore: state.mode,
      defaultParticipantState
    },
    "Voxa backend listening"
  );
});

const shutdown = async () => {
  logger.info("Shutting down backend");
  await state.disconnect();
  await prisma.$disconnect();
  httpServer.close(() => process.exit(0));
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
