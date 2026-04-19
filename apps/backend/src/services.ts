import { createHmac, randomUUID } from "node:crypto";

import type {
  Channel,
  Message,
  PrismaClient,
  User,
  WorkspaceRole
} from "@prisma/client";
import { CallStatus, ChannelType, MessageType } from "@prisma/client";
import sanitizeHtml from "sanitize-html";
import type {
  AuthResponse,
  ChannelSummaryDto,
  CreateChannelInput,
  CreateWorkspaceInput,
  IceServerDto,
  IceServersResponse,
  JoinCallAck,
  LiveCallParticipantDto,
  MemberDto,
  MessageDto,
  ParticipantState,
  SendMessageInput,
  UserDto,
  WorkspaceDetailsDto,
  WorkspaceSummaryDto
} from "@voxa/shared";

import { hashOpaqueToken } from "./security.js";
import type { AppConfig } from "./config.js";
import type { EphemeralStateStore, LiveCallParticipantState } from "./state.js";

export class ServiceError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
  }
}

export interface AppServicesContext {
  prisma: PrismaClient;
  state: EphemeralStateStore;
  hashPassword: (password: string) => Promise<string>;
  verifyPassword: (password: string, passwordHash: string) => Promise<boolean>;
  signAccessToken: (payload: { sub: string; sessionId: string }) => string;
}

export const defaultParticipantState: ParticipantState = {
  isMuted: false,
  isCameraEnabled: false,
  isScreenSharing: false
};

const DEFAULT_CHANNELS: Array<{
  name: string;
  type: ChannelType;
  topic: string;
}> = [
  { name: "general", type: ChannelType.TEXT, topic: "General discussion" },
  { name: "lounge", type: ChannelType.VOICE, topic: "Voice and video room" },
  { name: "stage", type: ChannelType.STAGE, topic: "Stage-like audio room" }
];

export const slugify = (value: string) =>
  value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

export const sanitizeMessageContent = (content: string) =>
  sanitizeHtml(content, { allowedTags: [], allowedAttributes: {} })
    .replace(/\u0000/g, "")
    .trim();

const serializeUser = (user: Pick<User, "id" | "email" | "username" | "createdAt" | "updatedAt">): UserDto => ({
  id: user.id,
  email: user.email,
  username: user.username,
  createdAt: user.createdAt.toISOString(),
  updatedAt: user.updatedAt.toISOString()
});

const serializeMessage = (
  message: Pick<Message, "id" | "channelId" | "authorId" | "content" | "type" | "createdAt"> & {
    author: Pick<User, "username">;
  }
): MessageDto => ({
  id: message.id,
  channelId: message.channelId,
  authorId: message.authorId,
  authorName: message.author.username,
  content: message.content,
  type: message.type,
  createdAt: message.createdAt.toISOString()
});

const serializeChannel = (
  channel: Pick<Channel, "id" | "workspaceId" | "name" | "type" | "topic" | "position">,
  unreadCount: number,
  activeCallSessionId: string | null
): ChannelSummaryDto => ({
  id: channel.id,
  workspaceId: channel.workspaceId,
  name: channel.name,
  type: channel.type,
  topic: channel.topic,
  position: channel.position,
  unreadCount,
  activeCallSessionId
});

const serializeMember = (
  member: {
    role: WorkspaceRole;
    user: Pick<User, "id" | "username" | "email">;
  },
  onlineUserIds: Set<string>
): MemberDto => ({
  userId: member.user.id,
  username: member.user.username,
  email: member.user.email,
  role: member.role,
  isOnline: onlineUserIds.has(member.user.id)
});

async function ensureUniqueWorkspaceSlug(prisma: PrismaClient, baseSlug: string) {
  let candidate = baseSlug;
  let suffix = 2;
  while (await prisma.workspace.findUnique({ where: { slug: candidate } })) {
    candidate = `${baseSlug}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

async function ensureUniqueChannelSlug(
  prisma: PrismaClient,
  workspaceId: string,
  baseSlug: string
) {
  let candidate = baseSlug;
  let suffix = 2;
  while (
    await prisma.channel.findUnique({
      where: {
        workspaceId_slug: {
          workspaceId,
          slug: candidate
        }
      }
    })
  ) {
    candidate = `${baseSlug}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export async function getCurrentUser(
  ctx: AppServicesContext,
  userId: string
): Promise<UserDto> {
  const user = await ctx.prisma.user.findUnique({ where: { id: userId } });

  if (!user) {
    throw new ServiceError(404, "User not found");
  }

  return serializeUser(user);
}

export async function registerUser(
  ctx: AppServicesContext,
  input: { email: string; username: string; password: string },
  meta?: { ipAddress?: string; userAgent?: string }
): Promise<AuthResponse> {
  const existingUser = await ctx.prisma.user.findFirst({
    where: {
      OR: [{ email: input.email }, { username: input.username }]
    }
  });

  if (existingUser) {
    throw new ServiceError(409, "Email or username already exists");
  }

  const passwordHash = await ctx.hashPassword(input.password);
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);

  const user = await ctx.prisma.user.create({
    data: {
      email: input.email,
      username: input.username,
      passwordHash,
      sessions: {
        create: {
          id: sessionId,
          tokenHash: hashOpaqueToken(sessionId),
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
          expiresAt
        }
      }
    }
  });

  return {
    accessToken: ctx.signAccessToken({ sub: user.id, sessionId }),
    user: serializeUser(user)
  };
}

export async function loginUser(
  ctx: AppServicesContext,
  input: { email: string; password: string },
  meta?: { ipAddress?: string; userAgent?: string }
): Promise<AuthResponse> {
  const user = await ctx.prisma.user.findUnique({
    where: { email: input.email }
  });

  if (!user || !(await ctx.verifyPassword(input.password, user.passwordHash))) {
    throw new ServiceError(401, "Invalid email or password");
  }

  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);

  await ctx.prisma.session.create({
    data: {
      id: sessionId,
      userId: user.id,
      tokenHash: hashOpaqueToken(sessionId),
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
      expiresAt
    }
  });

  return {
    accessToken: ctx.signAccessToken({ sub: user.id, sessionId }),
    user: serializeUser(user)
  };
}

export async function ensureWorkspaceMember(
  ctx: AppServicesContext,
  workspaceId: string,
  userId: string
) {
  const membership = await ctx.prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: {
        workspaceId,
        userId
      }
    },
    include: {
      workspace: true
    }
  });

  if (!membership) {
    throw new ServiceError(403, "Workspace access denied");
  }

  return membership;
}

export async function ensureChannelAccess(
  ctx: AppServicesContext,
  channelId: string,
  userId: string
) {
  const channel = await ctx.prisma.channel.findFirst({
    where: {
      id: channelId,
      workspace: {
        members: {
          some: {
            userId
          }
        }
      }
    },
    include: {
      workspace: true
    }
  });

  if (!channel) {
    throw new ServiceError(403, "Channel access denied");
  }

  return channel;
}

async function buildChannelUnreadMap(
  ctx: AppServicesContext,
  workspaceId: string,
  userId: string,
  channels: Array<Pick<Channel, "id">>
) {
  const memberships = await ctx.prisma.channelMember.findMany({
    where: {
      userId,
      channel: {
        workspaceId
      }
    },
    select: {
      channelId: true,
      lastSeenAt: true
    }
  });

  const lastSeenByChannel = new Map(
    memberships.map((membership) => [membership.channelId, membership.lastSeenAt])
  );

  const unreadEntries = await Promise.all(
    channels.map(async (channel) => {
      const lastSeenAt = lastSeenByChannel.get(channel.id);
      const unreadCount = await ctx.prisma.message.count({
        where: {
          channelId: channel.id,
          authorId: {
            not: userId
          },
          ...(lastSeenAt ? { createdAt: { gt: lastSeenAt } } : {})
        }
      });

      return [channel.id, unreadCount] as const;
    })
  );

  return new Map(unreadEntries);
}

async function buildActiveCallMap(
  ctx: AppServicesContext,
  channelIds: string[]
) {
  const activeCalls = await ctx.prisma.callSession.findMany({
    where: {
      channelId: {
        in: channelIds
      },
      status: CallStatus.ACTIVE
    },
    select: {
      id: true,
      channelId: true
    }
  });

  return new Map(activeCalls.map((call) => [call.channelId, call.id]));
}

export async function listWorkspacesForUser(
  ctx: AppServicesContext,
  userId: string
): Promise<WorkspaceSummaryDto[]> {
  const memberships = await ctx.prisma.workspaceMember.findMany({
    where: { userId },
    include: {
      workspace: {
        include: {
          channels: {
            orderBy: { position: "asc" }
          },
          members: true
        }
      }
    },
    orderBy: {
      joinedAt: "asc"
    }
  });

  return Promise.all(
    memberships.map(async (membership) => {
      const unreadMap = await buildChannelUnreadMap(
        ctx,
        membership.workspaceId,
        userId,
        membership.workspace.channels
      );
      const activeCallMap = await buildActiveCallMap(
        ctx,
        membership.workspace.channels.map((channel) => channel.id)
      );

      return {
        id: membership.workspace.id,
        name: membership.workspace.name,
        slug: membership.workspace.slug,
        role: membership.role,
        memberCount: membership.workspace.members.length,
        channels: membership.workspace.channels.map((channel) =>
          serializeChannel(
            channel,
            unreadMap.get(channel.id) ?? 0,
            activeCallMap.get(channel.id) ?? null
          )
        )
      };
    })
  );
}

export async function getWorkspaceDetails(
  ctx: AppServicesContext,
  workspaceId: string,
  userId: string
): Promise<WorkspaceDetailsDto> {
  const membership = await ensureWorkspaceMember(ctx, workspaceId, userId);

  const workspace = await ctx.prisma.workspace.findUnique({
    where: { id: workspaceId },
    include: {
      channels: {
        orderBy: { position: "asc" }
      },
      members: {
        include: {
          user: true
        },
        orderBy: {
          joinedAt: "asc"
        }
      }
    }
  });

  if (!workspace) {
    throw new ServiceError(404, "Workspace not found");
  }

  const [onlineUserIds, unreadMap, activeCallMap] = await Promise.all([
    ctx.state.listOnlineUserIds(workspace.members.map((member) => member.userId)),
    buildChannelUnreadMap(ctx, workspace.id, userId, workspace.channels),
    buildActiveCallMap(
      ctx,
      workspace.channels.map((channel) => channel.id)
    )
  ]);

  const onlineSet = new Set(onlineUserIds);

  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    role: membership.role,
    channels: workspace.channels.map((channel) =>
      serializeChannel(
        channel,
        unreadMap.get(channel.id) ?? 0,
        activeCallMap.get(channel.id) ?? null
      )
    ),
    members: workspace.members.map((member) => serializeMember(member, onlineSet))
  };
}

export async function createWorkspace(
  ctx: AppServicesContext,
  userId: string,
  input: CreateWorkspaceInput
): Promise<WorkspaceDetailsDto> {
  const slug = await ensureUniqueWorkspaceSlug(ctx.prisma, slugify(input.name));

  const workspace = await ctx.prisma.workspace.create({
    data: {
      name: input.name,
      slug,
      ownerId: userId,
      members: {
        create: {
          userId,
          role: "OWNER"
        }
      },
      channels: {
        create: DEFAULT_CHANNELS.map((channel, index) => ({
          ...channel,
          slug: slugify(channel.name),
          position: index
        }))
      }
    }
  });

  return getWorkspaceDetails(ctx, workspace.id, userId);
}

export async function createChannel(
  ctx: AppServicesContext,
  workspaceId: string,
  userId: string,
  input: CreateChannelInput
): Promise<ChannelSummaryDto> {
  const membership = await ensureWorkspaceMember(ctx, workspaceId, userId);
  if (membership.role !== "OWNER") {
    throw new ServiceError(403, "Only workspace owners can create channels");
  }

  const baseSlug = slugify(input.name);
  const slug = await ensureUniqueChannelSlug(ctx.prisma, workspaceId, baseSlug);
  const position =
    (await ctx.prisma.channel.count({
      where: { workspaceId }
    })) ?? 0;

  const channel = await ctx.prisma.channel.create({
    data: {
      workspaceId,
      name: input.name,
      slug,
      type: input.type,
      topic: input.topic,
      position
    }
  });

  return serializeChannel(channel, 0, null);
}

export async function listChannelMessages(
  ctx: AppServicesContext,
  channelId: string,
  userId: string,
  take = 50
): Promise<MessageDto[]> {
  const channel = await ensureChannelAccess(ctx, channelId, userId);

  await ctx.prisma.channelMember.upsert({
    where: {
      channelId_userId: {
        channelId: channel.id,
        userId
      }
    },
    update: {},
    create: {
      channelId: channel.id,
      userId
    }
  });

  const messages = await ctx.prisma.message.findMany({
    where: {
      channelId
    },
    include: {
      author: {
        select: {
          username: true
        }
      }
    },
    orderBy: {
      createdAt: "desc"
    },
    take
  });

  return messages.reverse().map(serializeMessage);
}

export async function markChannelRead(
  ctx: AppServicesContext,
  channelId: string,
  userId: string
) {
  await ensureChannelAccess(ctx, channelId, userId);
  await ctx.prisma.channelMember.upsert({
    where: {
      channelId_userId: {
        channelId,
        userId
      }
    },
    update: {
      lastSeenAt: new Date()
    },
    create: {
      channelId,
      userId,
      lastSeenAt: new Date()
    }
  });
}

export async function createMessage(
  ctx: AppServicesContext,
  channelId: string,
  userId: string,
  input: SendMessageInput
): Promise<MessageDto> {
  const channel = await ensureChannelAccess(ctx, channelId, userId);
  if (channel.type !== ChannelType.TEXT) {
    throw new ServiceError(400, "Messages can only be sent to text channels");
  }

  const content = sanitizeMessageContent(input.content);
  if (!content) {
    throw new ServiceError(400, "Message content cannot be empty");
  }

  const message = await ctx.prisma.message.create({
    data: {
      channelId,
      authorId: userId,
      type: MessageType.TEXT,
      content
    },
    include: {
      author: {
        select: {
          username: true
        }
      }
    }
  });

  await ctx.prisma.channelMember.upsert({
    where: {
      channelId_userId: {
        channelId,
        userId
      }
    },
    update: {
      lastSeenAt: new Date(),
      lastReadMessageId: message.id
    },
    create: {
      channelId,
      userId,
      lastSeenAt: new Date(),
      lastReadMessageId: message.id
    }
  });

  return serializeMessage(message);
}

export async function joinCall(
  ctx: AppServicesContext,
  params: {
    channelId: string;
    userId: string;
    socketId: string;
    username: string;
    state: ParticipantState;
  }
): Promise<JoinCallAck> {
  const channel = await ensureChannelAccess(ctx, params.channelId, params.userId);
  if (channel.type === ChannelType.TEXT) {
    throw new ServiceError(400, "Calls are only supported in voice or stage channels");
  }

  let callSession = await ctx.prisma.callSession.findFirst({
    where: {
      channelId: channel.id,
      status: CallStatus.ACTIVE
    }
  });

  if (!callSession) {
    callSession = await ctx.prisma.callSession.create({
      data: {
        workspaceId: channel.workspaceId,
        channelId: channel.id,
        createdById: params.userId,
        status: CallStatus.ACTIVE
      }
    });
  }

  await ctx.prisma.callParticipant.upsert({
    where: {
      callSessionId_userId: {
        callSessionId: callSession.id,
        userId: params.userId
      }
    },
    update: {
      socketId: params.socketId,
      isMuted: params.state.isMuted,
      isCameraEnabled: params.state.isCameraEnabled,
      isScreenSharing: params.state.isScreenSharing,
      leftAt: null
    },
    create: {
      callSessionId: callSession.id,
      userId: params.userId,
      socketId: params.socketId,
      isMuted: params.state.isMuted,
      isCameraEnabled: params.state.isCameraEnabled,
      isScreenSharing: params.state.isScreenSharing
    }
  });

  const liveParticipant: LiveCallParticipantState = {
    userId: params.userId,
    username: params.username,
    socketId: params.socketId,
    joinedAt: new Date().toISOString(),
    state: params.state
  };

  await ctx.state.upsertParticipant(callSession.id, liveParticipant);
  const participants = await ctx.state.listParticipants(callSession.id);

  return {
    callSessionId: callSession.id,
    participants: participants.map(serializeLiveParticipant)
  };
}

export async function updateParticipantState(
  ctx: AppServicesContext,
  params: {
    callSessionId: string;
    userId: string;
    state: ParticipantState;
  }
) {
  const participant = await ctx.prisma.callParticipant.findUnique({
    where: {
      callSessionId_userId: {
        callSessionId: params.callSessionId,
        userId: params.userId
      }
    },
    include: {
      user: true,
      callSession: true
    }
  });

  if (!participant || participant.callSession.status !== CallStatus.ACTIVE) {
    throw new ServiceError(404, "Call participant not found");
  }

  await ctx.prisma.callParticipant.update({
    where: {
      callSessionId_userId: {
        callSessionId: params.callSessionId,
        userId: params.userId
      }
    },
    data: {
      isMuted: params.state.isMuted,
      isCameraEnabled: params.state.isCameraEnabled,
      isScreenSharing: params.state.isScreenSharing
    }
  });

  const liveParticipant =
    (await ctx.state.updateParticipantState(
      params.callSessionId,
      params.userId,
      params.state
    )) ??
    ({
      userId: participant.userId,
      username: participant.user.username,
      socketId: participant.socketId,
      joinedAt: participant.joinedAt.toISOString(),
      state: params.state
    } satisfies LiveCallParticipantState);

  await ctx.state.upsertParticipant(params.callSessionId, liveParticipant);
  return serializeLiveParticipant(liveParticipant);
}

export async function leaveCall(
  ctx: AppServicesContext,
  params: {
    callSessionId: string;
    userId: string;
  }
) {
  const participant = await ctx.prisma.callParticipant.findUnique({
    where: {
      callSessionId_userId: {
        callSessionId: params.callSessionId,
        userId: params.userId
      }
    }
  });

  if (!participant) {
    return;
  }

  await ctx.prisma.callParticipant.update({
    where: {
      callSessionId_userId: {
        callSessionId: params.callSessionId,
        userId: params.userId
      }
    },
    data: {
      leftAt: new Date()
    }
  });

  await ctx.state.removeParticipant(params.callSessionId, params.userId);
  const remaining = await ctx.state.listParticipants(params.callSessionId);

  if (remaining.length === 0) {
    await ctx.prisma.callSession.updateMany({
      where: {
        id: params.callSessionId,
        status: CallStatus.ACTIVE
      },
      data: {
        status: CallStatus.ENDED,
        endedAt: new Date()
      }
    });
    await ctx.state.clearCall(params.callSessionId);
  }
}

export const serializeLiveParticipant = (
  participant: LiveCallParticipantState
): LiveCallParticipantDto => ({
  userId: participant.userId,
  username: participant.username,
  socketId: participant.socketId,
  joinedAt: participant.joinedAt,
  state: participant.state
});

export function buildIceServers(
  config: Pick<
    AppConfig,
    | "TURN_CREDENTIAL_TTL_SECONDS"
    | "TURN_PASSWORD"
    | "TURN_PORT"
    | "TURN_SECRET"
    | "TURN_USERNAME"
    | "turnRealm"
    | "turnServerHost"
  >,
  userId: string
): IceServersResponse {
  const iceServers: IceServerDto[] = [
    {
      urls: "stun:stun.l.google.com:19302"
    }
  ];

  if (config.turnServerHost) {
    iceServers.push({
      urls: `stun:${config.turnServerHost}:${config.TURN_PORT}`
    });
  }

  if (!config.turnServerHost || !config.turnRealm) {
    return {
      iceServers,
      ttlSeconds: null
    };
  }

  const turnUrls = [
    `turn:${config.turnServerHost}:${config.TURN_PORT}?transport=udp`,
    `turn:${config.turnServerHost}:${config.TURN_PORT}?transport=tcp`
  ];

  if (config.TURN_SECRET) {
    const expiresAt =
      Math.floor(Date.now() / 1000) + config.TURN_CREDENTIAL_TTL_SECONDS;
    const username = `${expiresAt}:${userId}`;
    const credential = createTurnRestCredential(username, config.TURN_SECRET);

    iceServers.push({
      urls: turnUrls,
      username,
      credential
    });

    return {
      iceServers,
      ttlSeconds: config.TURN_CREDENTIAL_TTL_SECONDS
    };
  }

  if (config.TURN_USERNAME && config.TURN_PASSWORD) {
    iceServers.push({
      urls: turnUrls,
      username: config.TURN_USERNAME,
      credential: config.TURN_PASSWORD
    });
  }

  return {
    iceServers,
    ttlSeconds: null
  };
}

function createTurnRestCredential(username: string, secret: string) {
  return createHmac("sha1", secret).update(username).digest("base64");
}
