import type {
  LiveCallParticipantDto,
  MessageDto,
  UserDto,
  WorkspaceDetailsDto,
  WorkspaceSummaryDto
} from "@voxa/shared";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

interface ActiveCallState {
  channelId: string;
  callSessionId: string;
  participants: Record<string, LiveCallParticipantDto>;
}

interface AppState {
  token: string | null;
  user: UserDto | null;
  workspaces: WorkspaceSummaryDto[];
  workspaceDetails: Record<string, WorkspaceDetailsDto>;
  messages: Record<string, MessageDto[]>;
  typingByChannel: Record<string, Array<{ userId: string; username: string }>>;
  selectedWorkspaceId: string | null;
  selectedChannelId: string | null;
  activeCall: ActiveCallState | null;
  error: string | null;
  setSession(token: string, user: UserDto): void;
  clearSession(): void;
  setWorkspaces(workspaces: WorkspaceSummaryDto[]): void;
  upsertWorkspaceDetails(details: WorkspaceDetailsDto): void;
  selectWorkspace(workspaceId: string | null): void;
  selectChannel(channelId: string | null): void;
  setMessages(channelId: string, messages: MessageDto[]): void;
  applyIncomingMessage(
    message: MessageDto,
    currentUserId: string | undefined,
    selectedChannelId: string | null
  ): void;
  setTyping(channelId: string, users: Array<{ userId: string; username: string }>): void;
  setPresenceSnapshot(workspaceId: string, onlineUserIds: string[]): void;
  updatePresence(workspaceId: string, userId: string, status: "online" | "offline"): void;
  markChannelReadLocal(channelId: string): void;
  setChannelActiveCall(channelId: string, callSessionId: string | null): void;
  setActiveCall(callSessionId: string, channelId: string, participants: LiveCallParticipantDto[]): void;
  upsertCallParticipant(participant: LiveCallParticipantDto): void;
  removeCallParticipant(userId: string): void;
  clearActiveCall(): void;
  setError(message: string | null): void;
}

function patchChannel(
  workspaces: WorkspaceSummaryDto[],
  details: Record<string, WorkspaceDetailsDto>,
  channelId: string,
  patch: (channel: WorkspaceSummaryDto["channels"][number]) => WorkspaceSummaryDto["channels"][number]
) {
  return {
    workspaces: workspaces.map((workspace) => ({
      ...workspace,
      channels: workspace.channels.map((channel) =>
        channel.id === channelId ? patch(channel) : channel
      )
    })),
    details: Object.fromEntries(
      Object.entries(details).map(([workspaceId, workspace]) => [
        workspaceId,
        {
          ...workspace,
          channels: workspace.channels.map((channel) =>
            channel.id === channelId ? patch(channel) : channel
          )
        }
      ])
    )
  };
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      token: null,
      user: null,
      workspaces: [],
      workspaceDetails: {},
      messages: {},
      typingByChannel: {},
      selectedWorkspaceId: null,
      selectedChannelId: null,
      activeCall: null,
      error: null,
      setSession: (token, user) => set({ token, user, error: null }),
      clearSession: () =>
        set({
          token: null,
          user: null,
          workspaces: [],
          workspaceDetails: {},
          messages: {},
          typingByChannel: {},
          selectedWorkspaceId: null,
          selectedChannelId: null,
          activeCall: null,
          error: null
        }),
      setWorkspaces: (workspaces) => set({ workspaces }),
      upsertWorkspaceDetails: (details) =>
        set((state) => {
          const existing = state.workspaces.find((workspace) => workspace.id === details.id);
          const summary = {
            id: details.id,
            name: details.name,
            slug: details.slug,
            role: details.role,
            memberCount: details.members.length,
            channels: details.channels
          };

          return {
            workspaceDetails: {
              ...state.workspaceDetails,
              [details.id]: details
            },
            workspaces: existing
              ? state.workspaces.map((workspace) =>
                  workspace.id === details.id ? summary : workspace
                )
              : [...state.workspaces, summary]
          };
        }),
      selectWorkspace: (selectedWorkspaceId) => set({ selectedWorkspaceId }),
      selectChannel: (selectedChannelId) => set({ selectedChannelId }),
      setMessages: (channelId, messages) =>
        set((state) => ({
          messages: {
            ...state.messages,
            [channelId]: messages
          }
        })),
      applyIncomingMessage: (message, currentUserId, selectedChannelId) =>
        set((state) => {
          const existing = state.messages[message.channelId] ?? [];
          const nextMessages = existing.some((candidate) => candidate.id === message.id)
            ? existing
            : [...existing, message];

          const shouldIncrement =
            message.authorId !== currentUserId && message.channelId !== selectedChannelId;
          const nextChannels = patchChannel(
            state.workspaces,
            state.workspaceDetails,
            message.channelId,
            (channel) => ({
              ...channel,
              unreadCount: shouldIncrement ? channel.unreadCount + 1 : 0
            })
          );

          return {
            messages: {
              ...state.messages,
              [message.channelId]: nextMessages
            },
            workspaces: nextChannels.workspaces,
            workspaceDetails: nextChannels.details
          };
        }),
      setTyping: (channelId, users) =>
        set((state) => ({
          typingByChannel: {
            ...state.typingByChannel,
            [channelId]: users
          }
        })),
      setPresenceSnapshot: (workspaceId, onlineUserIds) =>
        set((state) => {
          const workspace = state.workspaceDetails[workspaceId];
          if (!workspace) {
            return state;
          }

          return {
            workspaceDetails: {
              ...state.workspaceDetails,
              [workspaceId]: {
                ...workspace,
                members: workspace.members.map((member) => ({
                  ...member,
                  isOnline: onlineUserIds.includes(member.userId)
                }))
              }
            }
          };
        }),
      updatePresence: (workspaceId, userId, status) =>
        set((state) => {
          const workspace = state.workspaceDetails[workspaceId];
          if (!workspace) {
            return state;
          }

          return {
            workspaceDetails: {
              ...state.workspaceDetails,
              [workspaceId]: {
                ...workspace,
                members: workspace.members.map((member) =>
                  member.userId === userId
                    ? { ...member, isOnline: status === "online" }
                    : member
                )
              }
            }
          };
        }),
      markChannelReadLocal: (channelId) =>
        set((state) => {
          const nextChannels = patchChannel(
            state.workspaces,
            state.workspaceDetails,
            channelId,
            (channel) => ({
              ...channel,
              unreadCount: 0
            })
          );

          return {
            workspaces: nextChannels.workspaces,
            workspaceDetails: nextChannels.details
          };
        }),
      setChannelActiveCall: (channelId, callSessionId) =>
        set((state) => {
          const nextChannels = patchChannel(
            state.workspaces,
            state.workspaceDetails,
            channelId,
            (channel) => ({
              ...channel,
              activeCallSessionId: callSessionId
            })
          );

          return {
            workspaces: nextChannels.workspaces,
            workspaceDetails: nextChannels.details
          };
        }),
      setActiveCall: (callSessionId, channelId, participants) =>
        set({
          activeCall: {
            callSessionId,
            channelId,
            participants: Object.fromEntries(
              participants.map((participant) => [participant.userId, participant])
            )
          }
        }),
      upsertCallParticipant: (participant) =>
        set((state) => ({
          activeCall: state.activeCall
            ? {
                ...state.activeCall,
                participants: {
                  ...state.activeCall.participants,
                  [participant.userId]: participant
                }
              }
            : null
        })),
      removeCallParticipant: (userId) =>
        set((state) => {
          if (!state.activeCall) {
            return state;
          }

          const participants = { ...state.activeCall.participants };
          delete participants[userId];
          return {
            activeCall: {
              ...state.activeCall,
              participants
            }
          };
        }),
      clearActiveCall: () => set({ activeCall: null }),
      setError: (error) => set({ error })
    }),
    {
      name: "voxa-app-store",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        token: state.token,
        user: state.user,
        selectedWorkspaceId: state.selectedWorkspaceId,
        selectedChannelId: state.selectedChannelId
      })
    }
  )
);
