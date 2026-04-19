import { z } from "zod";

export const workspaceRoleSchema = z.enum(["OWNER", "MEMBER"]);
export const channelTypeSchema = z.enum(["TEXT", "VOICE", "STAGE"]);
export const messageTypeSchema = z.enum(["TEXT", "SYSTEM"]);
export const callStatusSchema = z.enum(["ACTIVE", "ENDED"]);

export const registerSchema = z.object({
  email: z.string().email().max(120),
  username: z.string().min(3).max(32).regex(/^[a-zA-Z0-9_-]+$/),
  password: z.string().min(8).max(72)
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(72)
});

export const createWorkspaceSchema = z.object({
  name: z.string().min(3).max(64)
});

export const createChannelSchema = z.object({
  name: z.string().min(2).max(48),
  type: channelTypeSchema,
  topic: z.string().max(160).optional()
});

export const sendMessageSchema = z.object({
  content: z.string().min(1).max(2000)
});

export const readChannelSchema = z.object({
  channelId: z.string().min(1)
});

export const typingPayloadSchema = z.object({
  channelId: z.string().min(1),
  isTyping: z.boolean()
});

export const workspaceJoinPayloadSchema = z.object({
  workspaceId: z.string().min(1)
});

export const channelJoinPayloadSchema = z.object({
  channelId: z.string().min(1)
});

export const participantStateSchema = z.object({
  isMuted: z.boolean(),
  isCameraEnabled: z.boolean(),
  isScreenSharing: z.boolean()
});

export const joinCallPayloadSchema = z.object({
  channelId: z.string().min(1),
  withVideo: z.boolean().default(false),
  withAudio: z.boolean().default(true),
  isScreenSharing: z.boolean().default(false)
});

export const leaveCallPayloadSchema = z.object({
  callSessionId: z.string().min(1)
});

export const offerPayloadSchema = z.object({
  callSessionId: z.string().min(1),
  targetUserId: z.string().min(1),
  sdp: z.string().min(1)
});

export const answerPayloadSchema = z.object({
  callSessionId: z.string().min(1),
  targetUserId: z.string().min(1),
  sdp: z.string().min(1)
});

export const iceCandidatePayloadSchema = z.object({
  callSessionId: z.string().min(1),
  targetUserId: z.string().min(1),
  candidate: z.string().min(1),
  sdpMid: z.string().nullable().optional(),
  sdpMLineIndex: z.number().nullable().optional()
});

export const participantStateChangedPayloadSchema = z.object({
  callSessionId: z.string().min(1),
  state: participantStateSchema
});

export const socketEventNames = {
  workspaceJoin: "workspace:join",
  channelJoin: "channel:join",
  presenceSnapshot: "presence:snapshot",
  presenceUpdated: "presence:updated",
  typing: "chat:typing",
  typingSnapshot: "chat:typing-snapshot",
  messageCreated: "chat:message-created",
  joinCall: "join-call",
  leaveCall: "leave-call",
  offer: "offer",
  answer: "answer",
  iceCandidate: "ice-candidate",
  participantStateChanged: "participant-state-changed"
} as const;

export type SocketEventName =
  (typeof socketEventNames)[keyof typeof socketEventNames];

export const userSchema = z.object({
  id: z.string(),
  email: z.string().email(),
  username: z.string(),
  createdAt: z.string(),
  updatedAt: z.string()
});

export const memberSchema = z.object({
  userId: z.string(),
  username: z.string(),
  email: z.string().email(),
  role: workspaceRoleSchema,
  isOnline: z.boolean()
});

export const channelSummarySchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  type: channelTypeSchema,
  topic: z.string().nullable(),
  position: z.number(),
  unreadCount: z.number().int().nonnegative(),
  activeCallSessionId: z.string().nullable()
});

export const workspaceSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  role: workspaceRoleSchema,
  channels: z.array(channelSummarySchema),
  memberCount: z.number().int().nonnegative()
});

export const messageSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  authorId: z.string(),
  authorName: z.string(),
  content: z.string(),
  type: messageTypeSchema,
  createdAt: z.string()
});

export const liveCallParticipantSchema = z.object({
  userId: z.string(),
  username: z.string(),
  socketId: z.string(),
  joinedAt: z.string(),
  state: participantStateSchema
});

export const iceServerSchema = z.object({
  urls: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  username: z.string().min(1).optional(),
  credential: z.string().min(1).optional()
});

export const iceServersResponseSchema = z.object({
  iceServers: z.array(iceServerSchema).min(1),
  ttlSeconds: z.number().int().positive().nullable()
});

export const workspaceDetailsSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  role: workspaceRoleSchema,
  channels: z.array(channelSummarySchema),
  members: z.array(memberSchema)
});

export const authResponseSchema = z.object({
  accessToken: z.string(),
  user: userSchema
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;
export type CreateChannelInput = z.infer<typeof createChannelSchema>;
export type SendMessageInput = z.infer<typeof sendMessageSchema>;
export type TypingPayload = z.infer<typeof typingPayloadSchema>;
export type JoinCallPayload = z.infer<typeof joinCallPayloadSchema>;
export type LeaveCallPayload = z.infer<typeof leaveCallPayloadSchema>;
export type OfferPayload = z.infer<typeof offerPayloadSchema>;
export type AnswerPayload = z.infer<typeof answerPayloadSchema>;
export type IceCandidatePayload = z.infer<typeof iceCandidatePayloadSchema>;
export type ParticipantState = z.infer<typeof participantStateSchema>;
export type ParticipantStateChangedPayload = z.infer<
  typeof participantStateChangedPayloadSchema
>;
export type UserDto = z.infer<typeof userSchema>;
export type MemberDto = z.infer<typeof memberSchema>;
export type ChannelSummaryDto = z.infer<typeof channelSummarySchema>;
export type WorkspaceSummaryDto = z.infer<typeof workspaceSummarySchema>;
export type MessageDto = z.infer<typeof messageSchema>;
export type WorkspaceDetailsDto = z.infer<typeof workspaceDetailsSchema>;
export type AuthResponse = z.infer<typeof authResponseSchema>;
export type LiveCallParticipantDto = z.infer<typeof liveCallParticipantSchema>;
export type IceServerDto = z.infer<typeof iceServerSchema>;
export type IceServersResponse = z.infer<typeof iceServersResponseSchema>;

export interface JoinCallAck {
  callSessionId: string;
  participants: LiveCallParticipantDto[];
}

export interface SignalingEnvelope {
  callSessionId: string;
  fromUserId: string;
  fromUsername: string;
}
