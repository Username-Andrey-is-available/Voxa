import cors from "cors";
import express from "express";
import helmet from "helmet";
import pinoHttp from "pino-http";

import { createHttpRouter } from "./http.js";
import type { AppContext } from "./server.js";

export function createApp(ctx: AppContext) {
  const app = express();
  const httpLogger = pinoHttp as unknown as (options: {
    logger: AppContext["logger"];
  }) => express.RequestHandler;

  app.disable("x-powered-by");
  app.set("trust proxy", true);
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || ctx.config.corsAllowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }

        callback(new Error(`CORS origin denied: ${origin}`));
      },
      credentials: true
    })
  );
  app.use(helmet());
  app.use(express.json({ limit: "1mb" }));
  app.use(httpLogger({ logger: ctx.logger }));
  app.use(createHttpRouter(ctx));

  return app;
}
