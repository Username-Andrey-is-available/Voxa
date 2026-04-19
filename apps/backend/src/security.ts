import { createHash } from "node:crypto";

import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";

import { config } from "./config.js";

export interface AuthTokenPayload {
  sub: string;
  sessionId: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthTokenPayload;
    }
  }
}

export const hashPassword = (password: string) => bcrypt.hash(password, 10);
export const verifyPassword = (password: string, passwordHash: string) =>
  bcrypt.compare(password, passwordHash);

export const signAccessToken = (payload: AuthTokenPayload) =>
  jwt.sign(payload, config.JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: "12h"
  });

export const verifyAccessToken = (token: string) =>
  jwt.verify(token, config.JWT_SECRET) as AuthTokenPayload;

export const hashOpaqueToken = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;

  if (!header?.startsWith("Bearer ")) {
    res.status(401).json({ message: "Missing access token" });
    return;
  }

  try {
    req.auth = verifyAccessToken(header.slice("Bearer ".length));
    next();
  } catch {
    res.status(401).json({ message: "Invalid or expired access token" });
  }
}
