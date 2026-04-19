import { PrismaClient, WorkspaceRole, ChannelType, MessageType } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

const demoPassword = "demo1234";

const slugify = (value: string) =>
  value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

async function ensureUser(email: string, username: string) {
  const passwordHash = await bcrypt.hash(demoPassword, 10);

  return prisma.user.upsert({
    where: { email },
    update: { username, passwordHash },
    create: { email, username, passwordHash }
  });
}

async function ensureChannel(
  workspaceId: string,
  name: string,
  type: ChannelType,
  position: number,
  topic?: string
) {
  const slug = slugify(name);

  return prisma.channel.upsert({
    where: {
      workspaceId_slug: {
        workspaceId,
        slug
      }
    },
    update: { name, type, topic, position },
    create: { workspaceId, name, slug, type, topic, position }
  });
}

async function main() {
  const [demo, alice, bob] = await Promise.all([
    ensureUser("demo@voxa.local", "demo"),
    ensureUser("alice@voxa.local", "alice"),
    ensureUser("bob@voxa.local", "bob")
  ]);

  const community = await prisma.workspace.upsert({
    where: { slug: "demo-community" },
    update: { name: "Demo Community", ownerId: demo.id },
    create: {
      slug: "demo-community",
      name: "Demo Community",
      ownerId: demo.id
    }
  });

  const duo = await prisma.workspace.upsert({
    where: { slug: "project-duo" },
    update: { name: "Project Duo", ownerId: demo.id },
    create: {
      slug: "project-duo",
      name: "Project Duo",
      ownerId: demo.id
    }
  });

  await Promise.all([
    prisma.workspaceMember.upsert({
      where: {
        workspaceId_userId: {
          workspaceId: community.id,
          userId: demo.id
        }
      },
      update: { role: WorkspaceRole.OWNER },
      create: {
        workspaceId: community.id,
        userId: demo.id,
        role: WorkspaceRole.OWNER
      }
    }),
    prisma.workspaceMember.upsert({
      where: {
        workspaceId_userId: {
          workspaceId: community.id,
          userId: alice.id
        }
      },
      update: { role: WorkspaceRole.MEMBER },
      create: {
        workspaceId: community.id,
        userId: alice.id,
        role: WorkspaceRole.MEMBER
      }
    }),
    prisma.workspaceMember.upsert({
      where: {
        workspaceId_userId: {
          workspaceId: community.id,
          userId: bob.id
        }
      },
      update: { role: WorkspaceRole.MEMBER },
      create: {
        workspaceId: community.id,
        userId: bob.id,
        role: WorkspaceRole.MEMBER
      }
    }),
    prisma.workspaceMember.upsert({
      where: {
        workspaceId_userId: {
          workspaceId: duo.id,
          userId: demo.id
        }
      },
      update: { role: WorkspaceRole.OWNER },
      create: {
        workspaceId: duo.id,
        userId: demo.id,
        role: WorkspaceRole.OWNER
      }
    }),
    prisma.workspaceMember.upsert({
      where: {
        workspaceId_userId: {
          workspaceId: duo.id,
          userId: alice.id
        }
      },
      update: { role: WorkspaceRole.MEMBER },
      create: {
        workspaceId: duo.id,
        userId: alice.id,
        role: WorkspaceRole.MEMBER
      }
    })
  ]);

  const [general, announcements, lounge, stage, directText, privateCall] =
    await Promise.all([
      ensureChannel(community.id, "general", ChannelType.TEXT, 0, "Main team chat"),
      ensureChannel(
        community.id,
        "announcements",
        ChannelType.TEXT,
        1,
        "Low-volume updates"
      ),
      ensureChannel(community.id, "lounge", ChannelType.VOICE, 2, "Voice and video"),
      ensureChannel(community.id, "stage", ChannelType.STAGE, 3, "Townhall room"),
      ensureChannel(duo.id, "direct-text", ChannelType.TEXT, 0, "1:1 text room"),
      ensureChannel(duo.id, "private-call", ChannelType.VOICE, 1, "1:1 voice/video")
    ]);

  const channelMemberships = [
    [general.id, demo.id],
    [general.id, alice.id],
    [general.id, bob.id],
    [announcements.id, demo.id],
    [announcements.id, alice.id],
    [announcements.id, bob.id],
    [lounge.id, demo.id],
    [lounge.id, alice.id],
    [lounge.id, bob.id],
    [stage.id, demo.id],
    [stage.id, alice.id],
    [stage.id, bob.id],
    [directText.id, demo.id],
    [directText.id, alice.id],
    [privateCall.id, demo.id],
    [privateCall.id, alice.id]
  ] as const;

  await Promise.all(
    channelMemberships.map(([channelId, userId]) =>
      prisma.channelMember.upsert({
        where: { channelId_userId: { channelId, userId } },
        update: {},
        create: { channelId, userId }
      })
    )
  );

  const existingMessages = await prisma.message.count();
  if (existingMessages === 0) {
    await prisma.message.createMany({
      data: [
        {
          channelId: general.id,
          authorId: demo.id,
          type: MessageType.TEXT,
          content: "Welcome to Voxa MVP. Try text chat, presence and calls."
        },
        {
          channelId: general.id,
          authorId: alice.id,
          type: MessageType.TEXT,
          content: "Video calls work best in small groups up to 6-8 participants."
        },
        {
          channelId: announcements.id,
          authorId: demo.id,
          type: MessageType.TEXT,
          content: "Use demo / alice / bob with password demo1234."
        },
        {
          channelId: directText.id,
          authorId: alice.id,
          type: MessageType.TEXT,
          content: "This workspace models a private 1:1 chat in the MVP."
        }
      ]
    });
  }

  console.log("Seed complete. Demo accounts: demo@voxa.local / demo1234");
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
