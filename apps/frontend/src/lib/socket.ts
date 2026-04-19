import { io, type Socket } from "socket.io-client";

let socket: Socket | null = null;

const WS_URL = process.env.NEXT_PUBLIC_WS_URL?.replace(/\/$/, "") || undefined;
const SOCKET_PATH = "/ws";

export function connectSocket(token: string) {
  if (socket) {
    socket.disconnect();
  }

  socket = io(WS_URL, {
    path: SOCKET_PATH,
    autoConnect: true,
    transports: ["websocket"],
    reconnection: true,
    auth: {
      token
    }
  });

  return socket;
}

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
}
