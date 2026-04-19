import { Redis } from "ioredis";

import type { ParticipantState } from "@voxa/shared";

export interface TypingUser {
  userId: string;
  username: string;
}

export interface LiveCallParticipantState {
  userId: string;
  username: string;
  socketId: string;
  joinedAt: string;
  state: ParticipantState;
}

export interface EphemeralStateStore {
  mode: "memory" | "redis";
  markOnline(userId: string, socketId: string): Promise<boolean>;
  markOffline(userId: string, socketId: string): Promise<boolean>;
  listOnlineUserIds(userIds: string[]): Promise<string[]>;
  setTyping(channelId: string, user: TypingUser, isTyping: boolean): Promise<void>;
  listTyping(channelId: string): Promise<TypingUser[]>;
  clearTypingByUser(userId: string): Promise<string[]>;
  upsertParticipant(
    callSessionId: string,
    participant: LiveCallParticipantState
  ): Promise<void>;
  updateParticipantState(
    callSessionId: string,
    userId: string,
    state: ParticipantState
  ): Promise<LiveCallParticipantState | null>;
  listParticipants(callSessionId: string): Promise<LiveCallParticipantState[]>;
  removeParticipant(callSessionId: string, userId: string): Promise<void>;
  clearCall(callSessionId: string): Promise<void>;
  healthcheck(): Promise<boolean>;
  disconnect(): Promise<void>;
}

const sortParticipants = (participants: LiveCallParticipantState[]) =>
  participants.sort((left, right) => left.joinedAt.localeCompare(right.joinedAt));

class MemoryEphemeralStateStore implements EphemeralStateStore {
  public readonly mode = "memory" as const;
  private readonly onlineSockets = new Map<string, Set<string>>();
  private readonly typingByChannel = new Map<string, Map<string, TypingUser>>();
  private readonly typingIndex = new Map<string, Set<string>>();
  private readonly participantsByCall = new Map<
    string,
    Map<string, LiveCallParticipantState>
  >();

  async markOnline(userId: string, socketId: string) {
    const sockets = this.onlineSockets.get(userId) ?? new Set<string>();
    const wasOffline = sockets.size === 0;
    sockets.add(socketId);
    this.onlineSockets.set(userId, sockets);
    return wasOffline;
  }

  async markOffline(userId: string, socketId: string) {
    const sockets = this.onlineSockets.get(userId);
    if (!sockets) {
      return true;
    }

    sockets.delete(socketId);
    if (sockets.size === 0) {
      this.onlineSockets.delete(userId);
      return true;
    }

    return false;
  }

  async listOnlineUserIds(userIds: string[]) {
    return userIds.filter((userId) => (this.onlineSockets.get(userId)?.size ?? 0) > 0);
  }

  async setTyping(channelId: string, user: TypingUser, isTyping: boolean) {
    const channelUsers = this.typingByChannel.get(channelId) ?? new Map<string, TypingUser>();
    const userChannels = this.typingIndex.get(user.userId) ?? new Set<string>();

    if (isTyping) {
      channelUsers.set(user.userId, user);
      userChannels.add(channelId);
      this.typingByChannel.set(channelId, channelUsers);
      this.typingIndex.set(user.userId, userChannels);
      return;
    }

    channelUsers.delete(user.userId);
    userChannels.delete(channelId);
    if (channelUsers.size === 0) {
      this.typingByChannel.delete(channelId);
    } else {
      this.typingByChannel.set(channelId, channelUsers);
    }
    if (userChannels.size === 0) {
      this.typingIndex.delete(user.userId);
    } else {
      this.typingIndex.set(user.userId, userChannels);
    }
  }

  async listTyping(channelId: string) {
    return Array.from(this.typingByChannel.get(channelId)?.values() ?? []);
  }

  async clearTypingByUser(userId: string) {
    const channels = Array.from(this.typingIndex.get(userId) ?? []);
    for (const channelId of channels) {
      await this.setTyping(channelId, { userId, username: "" }, false);
    }
    return channels;
  }

  async upsertParticipant(callSessionId: string, participant: LiveCallParticipantState) {
    const participants =
      this.participantsByCall.get(callSessionId) ??
      new Map<string, LiveCallParticipantState>();
    participants.set(participant.userId, participant);
    this.participantsByCall.set(callSessionId, participants);
  }

  async updateParticipantState(
    callSessionId: string,
    userId: string,
    state: ParticipantState
  ) {
    const participants = this.participantsByCall.get(callSessionId);
    const participant = participants?.get(userId);
    if (!participants || !participant) {
      return null;
    }

    participants.set(userId, { ...participant, state });
    return participants.get(userId) ?? null;
  }

  async listParticipants(callSessionId: string) {
    return sortParticipants(
      Array.from(this.participantsByCall.get(callSessionId)?.values() ?? [])
    );
  }

  async removeParticipant(callSessionId: string, userId: string) {
    const participants = this.participantsByCall.get(callSessionId);
    participants?.delete(userId);
    if (participants?.size === 0) {
      this.participantsByCall.delete(callSessionId);
    }
  }

  async clearCall(callSessionId: string) {
    this.participantsByCall.delete(callSessionId);
  }

  async healthcheck() {
    return true;
  }

  async disconnect() {}
}

class RedisEphemeralStateStore implements EphemeralStateStore {
  public readonly mode = "redis" as const;

  constructor(private readonly redis: Redis) {}

  private presenceKey(userId: string) {
    return `presence:user:${userId}`;
  }

  private typingKey(channelId: string) {
    return `typing:channel:${channelId}`;
  }

  private typingIndexKey(userId: string) {
    return `typing:user:${userId}`;
  }

  private participantsKey(callSessionId: string) {
    return `call:${callSessionId}:participants`;
  }

  async markOnline(userId: string, socketId: string) {
    await this.redis.sadd(this.presenceKey(userId), socketId);
    const count = await this.redis.scard(this.presenceKey(userId));
    return count === 1;
  }

  async markOffline(userId: string, socketId: string) {
    await this.redis.srem(this.presenceKey(userId), socketId);
    const count = await this.redis.scard(this.presenceKey(userId));
    if (count === 0) {
      await this.redis.del(this.presenceKey(userId));
    }
    return count === 0;
  }

  async listOnlineUserIds(userIds: string[]) {
    const pipeline = this.redis.pipeline();
    for (const userId of userIds) {
      pipeline.scard(this.presenceKey(userId));
    }
    const results = await pipeline.exec();

    return userIds.filter((userId, index) => {
      const count = results?.[index]?.[1];
      return typeof count === "number" && count > 0;
    });
  }

  async setTyping(channelId: string, user: TypingUser, isTyping: boolean) {
    if (isTyping) {
      await this.redis.hset(this.typingKey(channelId), user.userId, JSON.stringify(user));
      await this.redis.sadd(this.typingIndexKey(user.userId), channelId);
      await this.redis.expire(this.typingKey(channelId), 15);
      await this.redis.expire(this.typingIndexKey(user.userId), 15);
      return;
    }

    await this.redis.hdel(this.typingKey(channelId), user.userId);
    await this.redis.srem(this.typingIndexKey(user.userId), channelId);
  }

  async listTyping(channelId: string) {
    const users = await this.redis.hvals(this.typingKey(channelId));
    return users.map((value: string) => JSON.parse(value) as TypingUser);
  }

  async clearTypingByUser(userId: string) {
    const channels = await this.redis.smembers(this.typingIndexKey(userId));
    if (channels.length === 0) {
      return [];
    }

    const pipeline = this.redis.pipeline();
    for (const channelId of channels) {
      pipeline.hdel(this.typingKey(channelId), userId);
    }
    pipeline.del(this.typingIndexKey(userId));
    await pipeline.exec();
    return channels;
  }

  async upsertParticipant(callSessionId: string, participant: LiveCallParticipantState) {
    await this.redis.hset(
      this.participantsKey(callSessionId),
      participant.userId,
      JSON.stringify(participant)
    );
  }

  async updateParticipantState(
    callSessionId: string,
    userId: string,
    state: ParticipantState
  ) {
    const raw = await this.redis.hget(this.participantsKey(callSessionId), userId);
    if (!raw) {
      return null;
    }

    const participant = JSON.parse(raw) as LiveCallParticipantState;
    const nextParticipant = { ...participant, state };
    await this.redis.hset(
      this.participantsKey(callSessionId),
      userId,
      JSON.stringify(nextParticipant)
    );
    return nextParticipant;
  }

  async listParticipants(callSessionId: string) {
    const values = await this.redis.hvals(this.participantsKey(callSessionId));
    return sortParticipants(
      values.map((value: string) => JSON.parse(value) as LiveCallParticipantState)
    );
  }

  async removeParticipant(callSessionId: string, userId: string) {
    await this.redis.hdel(this.participantsKey(callSessionId), userId);
    const remaining = await this.redis.hlen(this.participantsKey(callSessionId));
    if (remaining === 0) {
      await this.redis.del(this.participantsKey(callSessionId));
    }
  }

  async clearCall(callSessionId: string) {
    await this.redis.del(this.participantsKey(callSessionId));
  }

  async healthcheck() {
    return (await this.redis.ping()) === "PONG";
  }

  async disconnect() {
    await this.redis.quit();
  }
}

export function createEphemeralStateStore(redisUrl?: string): EphemeralStateStore {
  if (!redisUrl) {
    return new MemoryEphemeralStateStore();
  }

  const redis = new Redis(redisUrl, {
    lazyConnect: false,
    maxRetriesPerRequest: 1
  });

  redis.on("error", (error: unknown) => {
    console.error("Redis state store error", error);
  });

  return new RedisEphemeralStateStore(redis);
}
