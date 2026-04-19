import type { Server as HttpServer } from "node:http";

import { Server } from "socket.io";
import {
  answerPayloadSchema,
  iceCandidatePayloadSchema,
  joinCallPayloadSchema,
  offerPayloadSchema,
  participantStateChangedPayloadSchema,
  socketEventNames,
  typingPayloadSchema,
  workspaceJoinPayloadSchema,
  channelJoinPayloadSchema,
  leaveCallPayloadSchema
} from "@voxa/shared";

import {
  ServiceError,
  ensureChannelAccess,
  ensureWorkspaceMember,
  joinCall,
  leaveCall,
  updateParticipantState
} from "./services.js";
import { verifyAccessToken } from "./security.js";
import type { AppContext } from "./server.js";

interface ViewerSocketData {
  viewer: {
    userId: string;
    username: string;
  };
  activeCallSessionId?: string;
}

const workspaceRoom = (workspaceId: string) => `workspace:${workspaceId}`;
const channelRoom = (channelId: string) => `channel:${channelId}`;
const userRoom = (userId: string) => `user:${userId}`;
const callRoom = (callSessionId: string) => `call:${callSessionId}`;

function emitSocketError(
  socket: { emit(event: string, payload: unknown): void },
  event: string,
  error: unknown
) {
  const message =
    error instanceof ServiceError
      ? error.message
      : error instanceof Error
        ? error.message
        : "Unknown realtime error";

  socket.emit("socket:error", { event, message });
}

async function broadcastPresence(
  ctx: AppContext,
  userId: string,
  status: "online" | "offline"
) {
  const memberships = await ctx.prisma.workspaceMember.findMany({
    where: { userId },
    select: { workspaceId: true }
  });

  for (const membership of memberships) {
    ctx.io?.to(workspaceRoom(membership.workspaceId)).emit(
      socketEventNames.presenceUpdated,
      {
        workspaceId: membership.workspaceId,
        userId,
        status
      }
    );
  }
}

export function attachRealtimeServer(httpServer: HttpServer, ctx: AppContext) {
  const io = new Server(httpServer, {
    path: ctx.config.SOCKET_PATH,
    cors: {
      origin: ctx.config.corsAllowedOrigins,
      credentials: true
    }
  });

  ctx.io = io;

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth.token;
      if (typeof token !== "string") {
        next(new Error("Missing socket token"));
        return;
      }

      const payload = verifyAccessToken(token);
      const user = await ctx.prisma.user.findUnique({
        where: { id: payload.sub }
      });

      if (!user) {
        next(new Error("User not found"));
        return;
      }

      socket.data.viewer = {
        userId: user.id,
        username: user.username
      } satisfies ViewerSocketData["viewer"];
      next();
    } catch (error) {
      next(error as Error);
    }
  });

  io.on("connection", async (socket) => {
    const { userId, username } = socket.data.viewer;
    await socket.join(userRoom(userId));

    const becameOnline = await ctx.state.markOnline(userId, socket.id);
    if (becameOnline) {
      await broadcastPresence(ctx, userId, "online");
    }

    socket.on(socketEventNames.workspaceJoin, async (rawPayload) => {
      try {
        const payload = workspaceJoinPayloadSchema.parse(rawPayload);
        const workspace = await ensureWorkspaceMember(ctx, payload.workspaceId, userId);
        await socket.join(workspaceRoom(workspace.workspaceId));

        const members = await ctx.prisma.workspaceMember.findMany({
          where: { workspaceId: workspace.workspaceId },
          select: { userId: true }
        });
        const onlineUserIds = await ctx.state.listOnlineUserIds(
          members.map((member: { userId: string }) => member.userId)
        );

        socket.emit(socketEventNames.presenceSnapshot, {
          workspaceId: workspace.workspaceId,
          onlineUserIds
        });
      } catch (error) {
        emitSocketError(socket, socketEventNames.workspaceJoin, error);
      }
    });

    socket.on(socketEventNames.channelJoin, async (rawPayload) => {
      try {
        const payload = channelJoinPayloadSchema.parse(rawPayload);
        const channel = await ensureChannelAccess(ctx, payload.channelId, userId);
        await socket.join(channelRoom(channel.id));
        socket.emit(socketEventNames.typingSnapshot, {
          channelId: channel.id,
          users: await ctx.state.listTyping(channel.id)
        });
      } catch (error) {
        emitSocketError(socket, socketEventNames.channelJoin, error);
      }
    });

    socket.on(socketEventNames.typing, async (rawPayload) => {
      try {
        const payload = typingPayloadSchema.parse(rawPayload);
        await ensureChannelAccess(ctx, payload.channelId, userId);
        await ctx.state.setTyping(
          payload.channelId,
          { userId, username },
          payload.isTyping
        );
        io.to(channelRoom(payload.channelId)).emit(socketEventNames.typingSnapshot, {
          channelId: payload.channelId,
          users: await ctx.state.listTyping(payload.channelId)
        });
      } catch (error) {
        emitSocketError(socket, socketEventNames.typing, error);
      }
    });

    socket.on(socketEventNames.joinCall, async (rawPayload, ack) => {
      try {
        const payload = joinCallPayloadSchema.parse(rawPayload);
        const result = await joinCall(ctx, {
          channelId: payload.channelId,
          userId,
          socketId: socket.id,
          username,
          state: {
            isMuted: !payload.withAudio,
            isCameraEnabled: payload.withVideo,
            isScreenSharing: payload.isScreenSharing
          }
        });

        socket.data.activeCallSessionId = result.callSessionId;
        await socket.join(callRoom(result.callSessionId));

        const self = result.participants.find((participant) => participant.userId === userId);
        if (self) {
          socket.to(callRoom(result.callSessionId)).emit(
            socketEventNames.participantStateChanged,
            {
              callSessionId: result.callSessionId,
              participant: self,
              reason: "joined"
            }
          );
        }

        ack?.({ ok: true, data: result });
      } catch (error) {
        ack?.({
          ok: false,
          error: error instanceof Error ? error.message : "Failed to join call"
        });
      }
    });

    socket.on(socketEventNames.leaveCall, async (rawPayload, ack) => {
      try {
        const payload = leaveCallPayloadSchema.parse(rawPayload);
        await leaveCall(ctx, {
          callSessionId: payload.callSessionId,
          userId
        });
        await socket.leave(callRoom(payload.callSessionId));
        socket.data.activeCallSessionId = undefined;
        socket.to(callRoom(payload.callSessionId)).emit(
          socketEventNames.participantStateChanged,
          {
            callSessionId: payload.callSessionId,
            participant: {
              userId,
              username,
              socketId: socket.id,
              joinedAt: new Date().toISOString(),
              state: {
                isMuted: true,
                isCameraEnabled: false,
                isScreenSharing: false
              }
            },
            reason: "left"
          }
        );
        ack?.({ ok: true });
      } catch (error) {
        ack?.({
          ok: false,
          error: error instanceof Error ? error.message : "Failed to leave call"
        });
      }
    });

    socket.on(socketEventNames.participantStateChanged, async (rawPayload) => {
      try {
        const payload = participantStateChangedPayloadSchema.parse(rawPayload);
        const participant = await updateParticipantState(ctx, {
          callSessionId: payload.callSessionId,
          userId,
          state: payload.state
        });

        io.to(callRoom(payload.callSessionId)).emit(
          socketEventNames.participantStateChanged,
          {
            callSessionId: payload.callSessionId,
            participant,
            reason: "state"
          }
        );
      } catch (error) {
        emitSocketError(socket, socketEventNames.participantStateChanged, error);
      }
    });

    socket.on(socketEventNames.offer, async (rawPayload) => {
      try {
        const payload = offerPayloadSchema.parse(rawPayload);
        io.to(userRoom(payload.targetUserId)).emit(socketEventNames.offer, {
          callSessionId: payload.callSessionId,
          fromUserId: userId,
          fromUsername: username,
          sdp: payload.sdp
        });
      } catch (error) {
        emitSocketError(socket, socketEventNames.offer, error);
      }
    });

    socket.on(socketEventNames.answer, async (rawPayload) => {
      try {
        const payload = answerPayloadSchema.parse(rawPayload);
        io.to(userRoom(payload.targetUserId)).emit(socketEventNames.answer, {
          callSessionId: payload.callSessionId,
          fromUserId: userId,
          fromUsername: username,
          sdp: payload.sdp
        });
      } catch (error) {
        emitSocketError(socket, socketEventNames.answer, error);
      }
    });

    socket.on(socketEventNames.iceCandidate, async (rawPayload) => {
      try {
        const payload = iceCandidatePayloadSchema.parse(rawPayload);
        io.to(userRoom(payload.targetUserId)).emit(socketEventNames.iceCandidate, {
          callSessionId: payload.callSessionId,
          fromUserId: userId,
          fromUsername: username,
          candidate: payload.candidate,
          sdpMid: payload.sdpMid ?? null,
          sdpMLineIndex: payload.sdpMLineIndex ?? null
        });
      } catch (error) {
        emitSocketError(socket, socketEventNames.iceCandidate, error);
      }
    });

    socket.on("disconnect", async () => {
      try {
        if (socket.data.activeCallSessionId) {
          await leaveCall(ctx, {
            callSessionId: socket.data.activeCallSessionId,
            userId
          });
          socket.to(callRoom(socket.data.activeCallSessionId)).emit(
            socketEventNames.participantStateChanged,
            {
              callSessionId: socket.data.activeCallSessionId,
              participant: {
                userId,
                username,
                socketId: socket.id,
                joinedAt: new Date().toISOString(),
                state: {
                  isMuted: true,
                  isCameraEnabled: false,
                  isScreenSharing: false
                }
              },
              reason: "left"
            }
          );
        }

        const affectedChannels = await ctx.state.clearTypingByUser(userId);
        for (const channelId of affectedChannels) {
          io.to(channelRoom(channelId)).emit(socketEventNames.typingSnapshot, {
            channelId,
            users: await ctx.state.listTyping(channelId)
          });
        }

        const becameOffline = await ctx.state.markOffline(userId, socket.id);
        if (becameOffline) {
          await broadcastPresence(ctx, userId, "offline");
        }
      } catch (error) {
        ctx.logger.error({ error, userId }, "Socket disconnect cleanup failed");
      }
    });
  });

  return io;
}
