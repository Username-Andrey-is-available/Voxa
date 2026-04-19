import { describe, expect, it, vi } from "vitest";

import { loginUser, registerUser } from "../src/services.js";

describe("auth service", () => {
  it("registers a user with a hashed password and access token", async () => {
    const created: { passwordHash?: string; sessionId?: string } = {};

    const ctx = {
      prisma: {
        user: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockImplementation(async ({ data }) => {
            created.passwordHash = data.passwordHash;
            created.sessionId = data.sessions.create.id;
            return {
              id: "user-1",
              email: data.email,
              username: data.username,
              passwordHash: data.passwordHash,
              createdAt: new Date("2026-01-01T00:00:00.000Z"),
              updatedAt: new Date("2026-01-01T00:00:00.000Z")
            };
          })
        }
      },
      hashPassword: vi.fn().mockResolvedValue("hashed-pass"),
      verifyPassword: vi.fn(),
      signAccessToken: vi.fn().mockReturnValue("jwt-token")
    };

    const result = await registerUser(
      ctx as never,
      {
        email: "demo@example.com",
        username: "demo",
        password: "password123"
      },
      {
        ipAddress: "127.0.0.1",
        userAgent: "vitest"
      }
    );

    expect(result.accessToken).toBe("jwt-token");
    expect(result.user.email).toBe("demo@example.com");
    expect(created.passwordHash).toBe("hashed-pass");
    expect(created.sessionId).toBeTruthy();
  });

  it("rejects invalid credentials on login", async () => {
    const ctx = {
      prisma: {
        user: {
          findUnique: vi.fn().mockResolvedValue({
            id: "user-1",
            email: "demo@example.com",
            username: "demo",
            passwordHash: "stored-hash",
            createdAt: new Date(),
            updatedAt: new Date()
          })
        },
        session: {
          create: vi.fn()
        }
      },
      hashPassword: vi.fn(),
      verifyPassword: vi.fn().mockResolvedValue(false),
      signAccessToken: vi.fn()
    };

    await expect(
      loginUser(ctx as never, {
        email: "demo@example.com",
        password: "wrong-password"
      })
    ).rejects.toThrow("Invalid email or password");
  });
});
