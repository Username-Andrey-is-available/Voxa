import { describe, expect, it, vi } from "vitest";

import { createMessage } from "../src/services.js";

describe("message service", () => {
  it("sanitizes HTML before storing a message", async () => {
    const ctx = {
      prisma: {
        channel: {
          findFirst: vi.fn().mockResolvedValue({
            id: "channel-1",
            workspaceId: "workspace-1",
            type: "TEXT",
            workspace: { id: "workspace-1" }
          })
        },
        message: {
          create: vi.fn().mockImplementation(async ({ data }) => ({
            id: "message-1",
            channelId: data.channelId,
            authorId: data.authorId,
            content: data.content,
            type: data.type,
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            author: { username: "demo" }
          }))
        },
        channelMember: {
          upsert: vi.fn()
        }
      }
    };

    const result = await createMessage(ctx as never, "channel-1", "user-1", {
      content: "<b>Hello</b> <script>alert(1)</script>"
    });

    expect(result.content).toBe("Hello");
  });
});
