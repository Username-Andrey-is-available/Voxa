"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import {
  socketEventNames,
  type ChannelSummaryDto,
  type IceServerDto,
  type LiveCallParticipantDto,
  type MessageDto,
  type WorkspaceDetailsDto
} from "@voxa/shared";
import type { Socket } from "socket.io-client";

import { api } from "../lib/api";
import { connectSocket, disconnectSocket } from "../lib/socket";
import { MeshCallController } from "../lib/webrtc";
import { useAppStore } from "../store/app-store";
import { CallRoom } from "./call-room";

function formatTimestamp(timestamp: string) {
  return new Intl.DateTimeFormat("en", {
    hour: "2-digit",
    minute: "2-digit",
    month: "short",
    day: "numeric"
  }).format(new Date(timestamp));
}

function findCurrentChannel(
  workspace: WorkspaceDetailsDto | undefined,
  channelId: string | null
) {
  return workspace?.channels.find((channel) => channel.id === channelId) ?? null;
}

function toRtcIceServers(iceServers: IceServerDto[]): RTCIceServer[] {
  return iceServers.map((server) => ({
    urls: server.urls,
    username: server.username,
    credential: server.credential
  }));
}

export function AppShell() {
  const [hydrated, setHydrated] = useState(false);
  const [isAuthModeRegister, setIsAuthModeRegister] = useState(false);
  const [authForm, setAuthForm] = useState({
    email: "demo@voxa.local",
    username: "demo",
    password: "demo1234"
  });
  const [messageDraft, setMessageDraft] = useState("");
  const [socket, setSocket] = useState<Socket | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [isBusy, setIsBusy] = useState(false);

  const typingTimeoutRef = useRef<number | null>(null);
  const controllerRef = useRef<MeshCallController | null>(null);

  const {
    token,
    user,
    workspaces,
    workspaceDetails,
    messages,
    typingByChannel,
    selectedWorkspaceId,
    selectedChannelId,
    activeCall,
    error,
    setSession,
    clearSession,
    setWorkspaces,
    upsertWorkspaceDetails,
    selectWorkspace,
    selectChannel,
    setMessages,
    markChannelReadLocal,
    setChannelActiveCall,
    setActiveCall,
    clearActiveCall,
    setError
  } = useAppStore();

  const currentWorkspace = selectedWorkspaceId
    ? workspaceDetails[selectedWorkspaceId]
    : undefined;
  const currentChannel = findCurrentChannel(currentWorkspace, selectedChannelId);
  const currentMessages = currentChannel ? messages[currentChannel.id] ?? [] : [];
  const currentTypingUsers = currentChannel
    ? typingByChannel[currentChannel.id]?.filter((entry) => entry.userId !== user?.id) ?? []
    : [];

  useEffect(() => {
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated || !token) {
      return;
    }

    let cancelled = false;

    const bootstrap = async () => {
      try {
        const [viewer, workspaceList] = await Promise.all([
          api.me(token),
          api.listWorkspaces(token)
        ]);

        if (cancelled) {
          return;
        }

        setSession(token, viewer);
        setWorkspaces(workspaceList);

        if (workspaceList.length > 0) {
          const preferredWorkspace =
            workspaceList.find((workspace) => workspace.id === selectedWorkspaceId) ??
            workspaceList[0];
          if (preferredWorkspace) {
            selectWorkspace(preferredWorkspace.id);

            const preferredChannel =
              preferredWorkspace.channels.find(
                (channel) => channel.id === selectedChannelId
              ) ?? preferredWorkspace.channels[0];
            selectChannel(preferredChannel?.id ?? null);
          }
        } else {
          selectWorkspace(null);
          selectChannel(null);
        }
      } catch (bootstrapError) {
        clearSession();
        setError(
          bootstrapError instanceof Error
            ? bootstrapError.message
            : "Failed to restore the session"
        );
      }
    };

    void bootstrap();

    return () => {
      cancelled = true;
    };
  }, [
    hydrated,
    token,
    clearSession,
    selectedChannelId,
    selectedWorkspaceId,
    selectChannel,
    selectWorkspace,
    setError,
    setSession,
    setWorkspaces
  ]);

  useEffect(() => {
    if (!token || !hydrated) {
      disconnectSocket();
      setSocket(null);
      return;
    }

    const nextSocket = connectSocket(token);
    setSocket(nextSocket);

    const onConnect = () => {
      const state = useAppStore.getState();
      if (state.selectedWorkspaceId) {
        nextSocket.emit(socketEventNames.workspaceJoin, {
          workspaceId: state.selectedWorkspaceId
        });
      }

      if (state.selectedChannelId) {
        nextSocket.emit(socketEventNames.channelJoin, {
          channelId: state.selectedChannelId
        });
      }

      if (state.activeCall && controllerRef.current) {
        void api
          .getIceServers(token)
          .then((response) => {
            controllerRef.current?.updateIceServers(
              toRtcIceServers(response.iceServers)
            );
          })
          .catch((error) => {
            console.warn("Failed to refresh TURN credentials during reconnect", error);
          })
          .finally(() => {
            void controllerRef.current?.reconnect();
          });
      }
    };

    const onPresenceSnapshot = (payload: {
      workspaceId: string;
      onlineUserIds: string[];
    }) => {
      useAppStore
        .getState()
        .setPresenceSnapshot(payload.workspaceId, payload.onlineUserIds);
    };

    const onPresenceUpdated = (payload: {
      workspaceId: string;
      userId: string;
      status: "online" | "offline";
    }) => {
      useAppStore
        .getState()
        .updatePresence(payload.workspaceId, payload.userId, payload.status);
    };

    const onTypingSnapshot = (payload: {
      channelId: string;
      users: Array<{ userId: string; username: string }>;
    }) => {
      useAppStore.getState().setTyping(payload.channelId, payload.users);
    };

    const onMessageCreated = (message: MessageDto) => {
      const state = useAppStore.getState();
      state.applyIncomingMessage(message, state.user?.id, state.selectedChannelId);
    };

    const onParticipantChanged = (payload: {
      callSessionId: string;
      participant: LiveCallParticipantDto;
      reason: "joined" | "left" | "state";
    }) => {
      const state = useAppStore.getState();
      if (payload.reason === "left") {
        state.removeCallParticipant(payload.participant.userId);
        controllerRef.current?.removePeer(payload.participant.userId);
        return;
      }

      state.upsertCallParticipant(payload.participant);
      const workspace = state.selectedWorkspaceId
        ? state.workspaceDetails[state.selectedWorkspaceId]
        : undefined;
      const channel = findCurrentChannel(workspace, state.selectedChannelId);
      if (state.activeCall?.callSessionId !== payload.callSessionId && channel) {
        state.setChannelActiveCall(channel.id, payload.callSessionId);
      }
    };

    const onSocketError = (payload: { message: string }) => {
      useAppStore.getState().setError(payload.message);
    };

    nextSocket.on("connect", onConnect);
    nextSocket.on(socketEventNames.presenceSnapshot, onPresenceSnapshot);
    nextSocket.on(socketEventNames.presenceUpdated, onPresenceUpdated);
    nextSocket.on(socketEventNames.typingSnapshot, onTypingSnapshot);
    nextSocket.on(socketEventNames.messageCreated, onMessageCreated);
    nextSocket.on(socketEventNames.participantStateChanged, onParticipantChanged);
    nextSocket.on("socket:error", onSocketError);
    nextSocket.on(socketEventNames.offer, (payload) => {
      void controllerRef.current?.handleOffer(payload);
    });
    nextSocket.on(socketEventNames.answer, (payload) => {
      void controllerRef.current?.handleAnswer(payload);
    });
    nextSocket.on(socketEventNames.iceCandidate, (payload) => {
      void controllerRef.current?.handleIceCandidate(payload);
    });

    return () => {
      nextSocket.off("connect", onConnect);
      nextSocket.off(socketEventNames.presenceSnapshot, onPresenceSnapshot);
      nextSocket.off(socketEventNames.presenceUpdated, onPresenceUpdated);
      nextSocket.off(socketEventNames.typingSnapshot, onTypingSnapshot);
      nextSocket.off(socketEventNames.messageCreated, onMessageCreated);
      nextSocket.off(socketEventNames.participantStateChanged, onParticipantChanged);
      nextSocket.off("socket:error", onSocketError);
      nextSocket.off(socketEventNames.offer);
      nextSocket.off(socketEventNames.answer);
      nextSocket.off(socketEventNames.iceCandidate);
      disconnectSocket();
    };
  }, [hydrated, token]);

  useEffect(() => {
    if (!socket) {
      return;
    }

    if (selectedWorkspaceId) {
      socket.emit(socketEventNames.workspaceJoin, {
        workspaceId: selectedWorkspaceId
      });
    }

    if (selectedChannelId) {
      socket.emit(socketEventNames.channelJoin, {
        channelId: selectedChannelId
      });
    }
  }, [selectedChannelId, selectedWorkspaceId, socket]);

  useEffect(() => {
    if (!socket || !user) {
      controllerRef.current?.destroy();
      controllerRef.current = null;
      setLocalStream(null);
      setRemoteStreams({});
      return;
    }

    controllerRef.current?.destroy();
    controllerRef.current = new MeshCallController({
      socket,
      currentUserId: user.id,
      onLocalStream: setLocalStream,
      onRemoteStream: (remoteUserId, stream) => {
        setRemoteStreams((current) => ({ ...current, [remoteUserId]: stream }));
      },
      onRemoteStreamRemoved: (remoteUserId) => {
        setRemoteStreams((current) => {
          const next = { ...current };
          delete next[remoteUserId];
          return next;
        });
      },
      onError: (message) => setError(message)
    });

    return () => {
      controllerRef.current?.destroy();
      controllerRef.current = null;
    };
  }, [setError, socket, user]);

  useEffect(() => {
    if (!token || !controllerRef.current) {
      return;
    }

    let cancelled = false;

    const warmIceServers = async () => {
      try {
        const response = await api.getIceServers(token);
        if (!cancelled) {
          controllerRef.current?.updateIceServers(
            toRtcIceServers(response.iceServers)
          );
        }
      } catch (error) {
        console.warn("Failed to load ICE servers, using STUN fallback only", error);
      }
    };

    void warmIceServers();

    return () => {
      cancelled = true;
    };
  }, [socket, token, user]);

  useEffect(() => {
    if (!selectedWorkspaceId || !token) {
      return;
    }

    let cancelled = false;

    const loadWorkspace = async () => {
      try {
        const details = await api.getWorkspace(selectedWorkspaceId, token);
        if (cancelled) {
          return;
        }

        upsertWorkspaceDetails(details);
        socket?.emit(socketEventNames.workspaceJoin, {
          workspaceId: selectedWorkspaceId
        });

        const preferredChannel =
          details.channels.find((channel) => channel.id === selectedChannelId) ??
          details.channels[0];

        if (preferredChannel && preferredChannel.id !== selectedChannelId) {
          selectChannel(preferredChannel.id);
        }
      } catch (workspaceError) {
        setError(
          workspaceError instanceof Error
            ? workspaceError.message
            : "Failed to load workspace"
        );
      }
    };

    void loadWorkspace();

    return () => {
      cancelled = true;
    };
  }, [
    selectedChannelId,
    selectedWorkspaceId,
    selectChannel,
    setError,
    socket,
    token,
    upsertWorkspaceDetails
  ]);

  useEffect(() => {
    if (!currentChannel || !token) {
      return;
    }

    socket?.emit(socketEventNames.channelJoin, {
      channelId: currentChannel.id
    });

    if (currentChannel.type !== "TEXT") {
      return;
    }

    let cancelled = false;

    const loadMessages = async () => {
      try {
        const channelMessages = await api.getMessages(currentChannel.id, token);
        if (cancelled) {
          return;
        }
        setMessages(currentChannel.id, channelMessages);
        await api.markRead(currentChannel.id, token);
        markChannelReadLocal(currentChannel.id);
      } catch (messagesError) {
        setError(
          messagesError instanceof Error
            ? messagesError.message
            : "Failed to load messages"
        );
      }
    };

    void loadMessages();

    return () => {
      cancelled = true;
    };
  }, [currentChannel, markChannelReadLocal, setError, setMessages, socket, token]);

  const groupedChannels = useMemo(() => {
    const channels = currentWorkspace?.channels ?? [];
    return {
      text: channels.filter((channel) => channel.type === "TEXT"),
      voice: channels.filter((channel) => channel.type === "VOICE"),
      stage: channels.filter((channel) => channel.type === "STAGE")
    };
  }, [currentWorkspace?.channels]);

  const handleAuthSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsBusy(true);
    setError(null);

    try {
      const response = isAuthModeRegister
        ? await api.register(authForm)
        : await api.login({
            email: authForm.email,
            password: authForm.password
          });

      setSession(response.accessToken, response.user);
      const workspaceList = await api.listWorkspaces(response.accessToken);
      setWorkspaces(workspaceList);
      selectWorkspace(workspaceList[0]?.id ?? null);
      selectChannel(workspaceList[0]?.channels[0]?.id ?? null);
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : "Authentication failed");
    } finally {
      setIsBusy(false);
    }
  };

  const handleLogout = () => {
    controllerRef.current?.destroy();
    disconnectSocket();
    setRemoteStreams({});
    clearSession();
  };

  const handleCreateWorkspace = async () => {
    if (!token) {
      return;
    }

    const name = window.prompt("Workspace name", "New Workspace");
    if (!name) {
      return;
    }

    try {
      const details = await api.createWorkspace({ name }, token);
      upsertWorkspaceDetails(details);
      const workspaceList = await api.listWorkspaces(token);
      setWorkspaces(workspaceList);
      selectWorkspace(details.id);
      selectChannel(details.channels[0]?.id ?? null);
    } catch (workspaceError) {
      setError(
        workspaceError instanceof Error
          ? workspaceError.message
          : "Failed to create workspace"
      );
    }
  };

  const handleCreateChannel = async () => {
    if (!token || !currentWorkspace) {
      return;
    }

    const name = window.prompt("Channel name", "new-channel");
    if (!name) {
      return;
    }

    const typeInput = window
      .prompt("Channel type: TEXT, VOICE or STAGE", "TEXT")
      ?.toUpperCase();
    if (!typeInput || !["TEXT", "VOICE", "STAGE"].includes(typeInput)) {
      return;
    }

    const topic = window.prompt("Optional topic", "") ?? undefined;

    try {
      await api.createChannel(
        currentWorkspace.id,
        {
          name,
          type: typeInput as ChannelSummaryDto["type"],
          topic
        },
        token
      );
      const details = await api.getWorkspace(currentWorkspace.id, token);
      upsertWorkspaceDetails(details);
      selectChannel(details.channels.at(-1)?.id ?? null);
    } catch (channelError) {
      setError(
        channelError instanceof Error ? channelError.message : "Failed to create channel"
      );
    }
  };

  const handleSendMessage = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!token || !currentChannel || currentChannel.type !== "TEXT") {
      return;
    }

    const content = messageDraft.trim();
    if (!content) {
      return;
    }

    setMessageDraft("");
    if (typingTimeoutRef.current) {
      window.clearTimeout(typingTimeoutRef.current);
    }
    socket?.emit(socketEventNames.typing, {
      channelId: currentChannel.id,
      isTyping: false
    });

    try {
      await api.sendMessage(currentChannel.id, content, token);
      await api.markRead(currentChannel.id, token);
      markChannelReadLocal(currentChannel.id);
    } catch (messageError) {
      setError(
        messageError instanceof Error ? messageError.message : "Failed to send message"
      );
    }
  };

  const handleTyping = (value: string) => {
    setMessageDraft(value);
    if (!currentChannel || currentChannel.type !== "TEXT") {
      return;
    }

    socket?.emit(socketEventNames.typing, {
      channelId: currentChannel.id,
      isTyping: value.trim().length > 0
    });

    if (typingTimeoutRef.current) {
      window.clearTimeout(typingTimeoutRef.current);
    }

    typingTimeoutRef.current = window.setTimeout(() => {
      socket?.emit(socketEventNames.typing, {
        channelId: currentChannel.id,
        isTyping: false
      });
    }, 1200);
  };

  const handleJoinCall = async (withVideo: boolean) => {
    if (!currentChannel || !controllerRef.current || !token) {
      return;
    }

    setIsBusy(true);
    setError(null);

    try {
      try {
        const response = await api.getIceServers(token);
        controllerRef.current.updateIceServers(toRtcIceServers(response.iceServers));
      } catch (iceError) {
        console.warn("TURN credentials are unavailable, continuing with STUN only", iceError);
      }

      const result = await controllerRef.current.joinCall({
        channelId: currentChannel.id,
        withAudio: true,
        withVideo,
        isStage: currentChannel.type === "STAGE"
      });
      setActiveCall(result.callSessionId, currentChannel.id, result.participants);
      setChannelActiveCall(currentChannel.id, result.callSessionId);
    } catch (callError) {
      setError(callError instanceof Error ? callError.message : "Failed to join call");
    } finally {
      setIsBusy(false);
    }
  };

  const handleLeaveCall = async () => {
    if (!controllerRef.current || !activeCall) {
      return;
    }

    setIsBusy(true);

    try {
      await controllerRef.current.leaveCall();
      clearActiveCall();
      setRemoteStreams({});
      setChannelActiveCall(activeCall.channelId, null);
    } catch (callError) {
      setError(callError instanceof Error ? callError.message : "Failed to leave call");
    } finally {
      setIsBusy(false);
    }
  };

  const handleToggleMute = async () => {
    await controllerRef.current?.toggleMute();
  };

  const handleToggleCamera = async () => {
    await controllerRef.current?.toggleCamera();
  };

  const handleToggleScreenShare = async () => {
    await controllerRef.current?.toggleScreenShare();
  };

  if (!hydrated) {
    return <div className="flex min-h-screen items-center justify-center">Loading Voxa...</div>;
  }

  if (!token || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center p-8">
        <div className="surface soft-border w-full max-w-md rounded-[2rem] p-8 shadow-panel">
          <div className="mb-6">
            <p className="mb-2 text-sm uppercase tracking-[0.3em] text-accent">
              Voxa MVP
            </p>
            <h1 className="m-0 text-4xl font-semibold text-ink">Community chat without the bloat</h1>
            <p className="mb-0 mt-3 text-sm leading-6 text-ink/70">
              Demo credentials: <strong>demo@voxa.local</strong> / <strong>demo1234</strong>
            </p>
          </div>

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            <label className="block text-sm font-medium text-ink">
              Email
              <input
                value={authForm.email}
                onChange={(event) =>
                  setAuthForm((current) => ({ ...current, email: event.target.value }))
                }
                className="mt-2 w-full rounded-2xl border border-ink/10 bg-white px-4 py-3 outline-none ring-0 focus:border-accent"
              />
            </label>

            {isAuthModeRegister && (
              <label className="block text-sm font-medium text-ink">
                Username
                <input
                  value={authForm.username}
                  onChange={(event) =>
                    setAuthForm((current) => ({
                      ...current,
                      username: event.target.value
                    }))
                  }
                  className="mt-2 w-full rounded-2xl border border-ink/10 bg-white px-4 py-3 outline-none ring-0 focus:border-accent"
                />
              </label>
            )}

            <label className="block text-sm font-medium text-ink">
              Password
              <input
                type="password"
                value={authForm.password}
                onChange={(event) =>
                  setAuthForm((current) => ({ ...current, password: event.target.value }))
                }
                className="mt-2 w-full rounded-2xl border border-ink/10 bg-white px-4 py-3 outline-none ring-0 focus:border-accent"
              />
            </label>

            {error && (
              <div className="rounded-2xl bg-warning/10 px-4 py-3 text-sm text-warning">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={isBusy}
              className="w-full rounded-2xl bg-accent px-4 py-3 font-semibold text-white transition hover:bg-accent/90 disabled:opacity-60"
            >
              {isBusy ? "Please wait..." : isAuthModeRegister ? "Create account" : "Log in"}
            </button>
          </form>

          <button
            type="button"
            onClick={() => setIsAuthModeRegister((current) => !current)}
            className="mt-4 w-full text-sm text-ink/70 underline decoration-accent underline-offset-4"
          >
            {isAuthModeRegister ? "Use existing account" : "Create a new account"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid min-h-screen grid-cols-[88px_280px_minmax(0,1fr)_280px] gap-4 p-4">
      <aside className="sidebar-surface flex flex-col items-center gap-3 rounded-[2rem] p-4 shadow-panel">
        <button
          onClick={() => void handleCreateWorkspace()}
          className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/12 text-2xl transition hover:bg-white/20"
        >
          +
        </button>

        <div className="flex w-full flex-1 flex-col gap-3 overflow-auto">
          {workspaces.map((workspace) => (
            <button
              key={workspace.id}
              onClick={() => {
                selectWorkspace(workspace.id);
                selectChannel(workspace.channels[0]?.id ?? null);
              }}
              className={clsx(
                "mx-auto flex h-12 w-12 items-center justify-center rounded-2xl text-sm font-semibold uppercase tracking-[0.2em] transition",
                selectedWorkspaceId === workspace.id
                  ? "bg-accent text-white"
                  : "bg-white/10 text-white/80 hover:bg-white/16"
              )}
            >
              {workspace.name.slice(0, 2)}
            </button>
          ))}
        </div>

        <button
          onClick={() => void handleLogout()}
          className="rounded-2xl bg-white/10 px-3 py-2 text-xs uppercase tracking-[0.2em] text-white/80 transition hover:bg-white/16"
        >
          Exit
        </button>
      </aside>

      <aside className="surface soft-border flex flex-col rounded-[2rem] p-4 shadow-panel">
        <div className="mb-5">
          <p className="mb-1 text-xs uppercase tracking-[0.24em] text-accent">
            Workspace
          </p>
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="m-0 text-xl font-semibold text-ink">
                {currentWorkspace?.name ?? "No workspace"}
              </h2>
              <p className="m-0 text-sm text-ink/60">
                {currentWorkspace?.members.length ?? 0} members
              </p>
            </div>
            {currentWorkspace?.role === "OWNER" && (
              <button
                onClick={() => void handleCreateChannel()}
                className="rounded-2xl border border-ink/10 bg-panelStrong px-3 py-2 text-sm font-medium text-ink transition hover:border-accent hover:text-accent"
              >
                New Channel
              </button>
            )}
          </div>
        </div>

        {(["text", "voice", "stage"] as const).map((groupKey) => {
          const label =
            groupKey === "text" ? "Text" : groupKey === "voice" ? "Voice" : "Stage";
          const group = groupedChannels[groupKey];

          return (
            <div key={groupKey} className="mb-6">
              <p className="mb-2 text-xs uppercase tracking-[0.24em] text-ink/55">
                {label}
              </p>
              <div className="space-y-2">
                {group.map((channel) => (
                  <button
                    key={channel.id}
                    onClick={() => selectChannel(channel.id)}
                    className={clsx(
                      "flex w-full items-center justify-between rounded-2xl px-3 py-3 text-left transition",
                      selectedChannelId === channel.id
                        ? "bg-accentSoft text-accent"
                        : "bg-transparent text-ink/75 hover:bg-panelStrong"
                    )}
                  >
                    <span className="flex flex-col">
                      <span className="font-medium">{channel.name}</span>
                      <span className="text-xs uppercase tracking-[0.18em] opacity-70">
                        {channel.type}
                      </span>
                    </span>
                    <span className="flex items-center gap-2 text-xs">
                      {channel.activeCallSessionId && (
                        <span className="rounded-full bg-accent/10 px-2 py-1 text-accent">
                          live
                        </span>
                      )}
                      {channel.unreadCount > 0 && (
                        <span className="rounded-full bg-warning px-2 py-1 text-white">
                          {channel.unreadCount}
                        </span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </aside>

      <main className="surface soft-border flex min-h-0 flex-col rounded-[2rem] p-4 shadow-panel">
        {error && (
          <div className="mb-4 rounded-2xl bg-warning/10 px-4 py-3 text-sm text-warning">
            {error}
          </div>
        )}

        {!currentChannel && (
          <div className="flex h-full items-center justify-center text-ink/60">
            Select a channel to begin.
          </div>
        )}

        {currentChannel?.type === "TEXT" && (
          <>
            <header className="mb-4 flex items-center justify-between rounded-3xl bg-panelStrong px-5 py-4">
              <div>
                <h2 className="m-0 text-xl font-semibold text-ink">{currentChannel.name}</h2>
                <p className="m-0 text-sm text-ink/65">
                  {currentChannel.topic ?? "Realtime text channel"}
                </p>
              </div>
              <span className="rounded-full bg-accentSoft px-3 py-1 text-sm font-medium text-accent">
                Text Chat
              </span>
            </header>

            <div className="min-h-0 flex-1 space-y-3 overflow-auto pr-2">
              {currentMessages.map((message) => (
                <div
                  key={message.id}
                  className={clsx(
                    "rounded-3xl px-4 py-3",
                    message.authorId === user.id
                      ? "ml-auto max-w-[80%] bg-accent text-white"
                      : "max-w-[80%] bg-panelStrong text-ink"
                  )}
                >
                  <div className="mb-1 flex items-center justify-between gap-4 text-xs uppercase tracking-[0.16em] opacity-70">
                    <span>{message.authorName}</span>
                    <span>{formatTimestamp(message.createdAt)}</span>
                  </div>
                  <div className="whitespace-pre-wrap text-sm leading-6">{message.content}</div>
                </div>
              ))}
              {currentMessages.length === 0 && (
                <div className="rounded-3xl bg-panelStrong px-4 py-4 text-sm text-ink/65">
                  No messages yet. Send the first one.
                </div>
              )}
            </div>

            <div className="mt-3 h-6 text-sm text-ink/60">
              {currentTypingUsers.length > 0
                ? `${currentTypingUsers.map((entry) => entry.username).join(", ")} typing...`
                : ""}
            </div>

            <form onSubmit={handleSendMessage} className="mt-2 flex gap-3">
              <textarea
                value={messageDraft}
                onChange={(event) => handleTyping(event.target.value)}
                placeholder="Write a message"
                rows={3}
                className="min-h-[84px] flex-1 rounded-3xl border border-ink/10 bg-white px-4 py-3 outline-none focus:border-accent"
              />
              <button
                type="submit"
                className="rounded-3xl bg-accent px-6 py-3 font-semibold text-white transition hover:bg-accent/90"
              >
                Send
              </button>
            </form>
          </>
        )}

        {currentChannel && currentChannel.type !== "TEXT" && (
          <CallRoom
            channel={currentChannel}
            members={currentWorkspace?.members ?? []}
            currentUserId={user.id}
            participants={activeCall?.channelId === currentChannel.id ? activeCall.participants : {}}
            localStream={localStream}
            remoteStreams={remoteStreams}
            isBusy={isBusy}
            onJoinCall={handleJoinCall}
            onLeaveCall={handleLeaveCall}
            onToggleMute={handleToggleMute}
            onToggleCamera={handleToggleCamera}
            onToggleScreenShare={handleToggleScreenShare}
          />
        )}
      </main>

      <aside className="surface soft-border flex flex-col rounded-[2rem] p-4 shadow-panel">
        <div className="mb-4">
          <p className="mb-1 text-xs uppercase tracking-[0.24em] text-accent">Members</p>
          <h2 className="m-0 text-xl font-semibold text-ink">
            {currentWorkspace?.members.length ?? 0} in space
          </h2>
        </div>

        <div className="space-y-2 overflow-auto">
          {(currentWorkspace?.members ?? []).map((member) => (
            <div
              key={member.userId}
              className="flex items-center justify-between rounded-2xl bg-panelStrong px-3 py-3"
            >
              <div>
                <div className="font-medium text-ink">{member.username}</div>
                <div className="text-xs uppercase tracking-[0.16em] text-ink/55">
                  {member.role}
                </div>
              </div>
              <div className="flex items-center gap-2 text-xs text-ink/70">
                <span
                  className={clsx(
                    "h-2.5 w-2.5 rounded-full",
                    member.isOnline ? "bg-accent" : "bg-ink/20"
                  )}
                />
                {member.isOnline ? "online" : "offline"}
              </div>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}
