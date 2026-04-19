import type {
  AuthResponse,
  ChannelSummaryDto,
  CreateChannelInput,
  CreateWorkspaceInput,
  IceServersResponse,
  MessageDto,
  UserDto,
  WorkspaceDetailsDto,
  WorkspaceSummaryDto
} from "@voxa/shared";

const API_URL = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ?? "";

async function request<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const response = await fetch(API_URL ? `${API_URL}${path}` : path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {})
    },
    cache: "no-store"
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as
      | { message?: string }
      | null;
    throw new Error(payload?.message ?? `HTTP ${response.status}`);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export const api = {
  register: (payload: { email: string; username: string; password: string }) =>
    request<AuthResponse>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  login: (payload: { email: string; password: string }) =>
    request<AuthResponse>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  me: (token: string) => request<UserDto>("/api/auth/me", {}, token),
  listWorkspaces: (token: string) =>
    request<WorkspaceSummaryDto[]>("/api/workspaces", {}, token),
  getWorkspace: (workspaceId: string, token: string) =>
    request<WorkspaceDetailsDto>(`/api/workspaces/${workspaceId}`, {}, token),
  createWorkspace: (payload: CreateWorkspaceInput, token: string) =>
    request<WorkspaceDetailsDto>("/api/workspaces", {
      method: "POST",
      body: JSON.stringify(payload)
    }, token),
  createChannel: (
    workspaceId: string,
    payload: CreateChannelInput,
    token: string
  ) =>
    request<ChannelSummaryDto>(`/api/workspaces/${workspaceId}/channels`, {
      method: "POST",
      body: JSON.stringify(payload)
    }, token),
  getMessages: (channelId: string, token: string) =>
    request<MessageDto[]>(`/api/channels/${channelId}/messages`, {}, token),
  markRead: (channelId: string, token: string) =>
    request<void>(`/api/channels/${channelId}/read`, { method: "POST" }, token),
  getIceServers: (token: string) =>
    request<IceServersResponse>("/api/webrtc/ice-servers", {}, token),
  sendMessage: (channelId: string, content: string, token: string) =>
    request<MessageDto>(`/api/messages/channels/${channelId}`, {
      method: "POST",
      body: JSON.stringify({ content })
    }, token)
};
