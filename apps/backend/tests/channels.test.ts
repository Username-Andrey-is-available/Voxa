import { describe, expect, it, vi } from "vitest";

import { createChannel } from "../src/services.js";

describe("channel service", () => {
  it("allows owners to create a new channel", async () => {
    const ctx = {
      prisma: {
        workspaceMember: {
          findUnique: vi.fn().mockResolvedValue({
            workspaceId: "workspace-1",
            userId: "user-1",
            role: "OWNER",
            workspace: { id: "workspace-1" }
          })
        },
        channel: {
          findUnique: vi.fn().mockResolvedValue(null),
          count: vi.fn().mockResolvedValue(2),
          create: vi.fn().mockImplementation(async ({ data }) => ({
            id: "channel-3",
            workspaceId: data.workspaceId,
            name: data.name,
            type: data.type,
            topic: data.topic,
            position: data.position
          }))
        }
      }
    };

    const result = await createChannel(ctx as never, "workspace-1", "user-1", {
      name: "Roadmap",
      type: "TEXT",
      topic: "Planning"
    });

    expect(result.name).toBe("Roadmap");
    expect(result.position).toBe(2);
    expect(result.unreadCount).toBe(0);
  });

  it("rejects non-owners", async () => {
    const ctx = {
      prisma: {
        workspaceMember: {
          findUnique: vi.fn().mockResolvedValue({
            workspaceId: "workspace-1",
            userId: "user-2",
            role: "MEMBER",
            workspace: { id: "workspace-1" }
          })
        }
      }
    };

    await expect(
      createChannel(ctx as never, "workspace-1", "user-2", {
        name: "Secret",
        type: "TEXT"
      })
    ).rejects.toThrow("Only workspace owners can create channels");
  });
});
