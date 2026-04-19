import {
  socketEventNames,
  type JoinCallAck,
  type ParticipantState
} from "@voxa/shared";
import type { Socket } from "socket.io-client";

interface MeshCallControllerOptions {
  socket: Socket;
  currentUserId: string;
  onLocalStream(stream: MediaStream | null): void;
  onRemoteStream(userId: string, stream: MediaStream): void;
  onRemoteStreamRemoved(userId: string): void;
  onError(message: string): void;
}

interface ActiveCallOptions {
  channelId: string;
  callSessionId?: string;
  withAudio: boolean;
  withVideo: boolean;
  isStage: boolean;
}

const FALLBACK_ICE_SERVERS: RTCIceServer[] = [
  {
    urls: "stun:stun.l.google.com:19302"
  }
];

export class MeshCallController {
  private readonly peers = new Map<string, RTCPeerConnection>();
  private readonly remoteStreams = new Map<string, MediaStream>();
  private iceConfig: RTCConfiguration = {
    iceServers: FALLBACK_ICE_SERVERS,
    iceCandidatePoolSize: 4
  };
  private localStream = new MediaStream();
  private cameraTrack: MediaStreamTrack | null = null;
  private microphoneTrack: MediaStreamTrack | null = null;
  private screenTrack: MediaStreamTrack | null = null;
  private activeCall: ActiveCallOptions | null = null;

  constructor(private readonly options: MeshCallControllerOptions) {}

  updateIceServers(iceServers: RTCIceServer[]) {
    this.iceConfig = {
      ...this.iceConfig,
      iceServers: iceServers.length > 0 ? iceServers : FALLBACK_ICE_SERVERS
    };

    for (const peer of this.peers.values()) {
      try {
        peer.setConfiguration(this.iceConfig);
      } catch (error) {
        console.warn("Failed to update ICE configuration", error);
      }
    }
  }

  getLocalStream() {
    return this.localStream;
  }

  getState(): ParticipantState {
    return {
      isMuted: !this.microphoneTrack || !this.microphoneTrack.enabled,
      isCameraEnabled:
        Boolean(this.cameraTrack && this.cameraTrack.enabled) &&
        this.screenTrack === null,
      isScreenSharing: Boolean(this.screenTrack)
    };
  }

  async joinCall(params: {
    channelId: string;
    withAudio: boolean;
    withVideo: boolean;
    isStage: boolean;
  }) {
    await this.prepareLocalMedia(params.withAudio, params.withVideo && !params.isStage);

    const ack = await this.emitAck<JoinCallAck>(socketEventNames.joinCall, {
      channelId: params.channelId,
      withAudio: params.withAudio && Boolean(this.microphoneTrack),
      withVideo: params.withVideo && Boolean(this.cameraTrack),
      isScreenSharing: false
    });

    this.activeCall = {
      ...params,
      callSessionId: ack.callSessionId
    };

    await Promise.all(
      ack.participants
        .filter((participant) => participant.userId !== this.options.currentUserId)
        .map((participant) => this.createPeerConnection(participant.userId, true))
    );

    return ack;
  }

  async reconnect() {
    if (!this.activeCall) {
      return null;
    }

    this.closeAllPeers();
    return this.joinCall({
      channelId: this.activeCall.channelId,
      withAudio: Boolean(this.microphoneTrack),
      withVideo: Boolean(this.cameraTrack || this.screenTrack),
      isStage: this.activeCall.isStage
    });
  }

  async leaveCall() {
    if (!this.activeCall?.callSessionId) {
      return;
    }

    await this.emitAck(socketEventNames.leaveCall, {
      callSessionId: this.activeCall.callSessionId
    });

    this.closeAllPeers();
    this.stopAllLocalTracks();
    this.activeCall = null;
  }

  async toggleMute() {
    if (!this.microphoneTrack) {
      try {
        await this.prepareLocalMedia(true, false);
      } catch {
        return;
      }
    }

    if (!this.microphoneTrack) {
      return;
    }

    this.microphoneTrack.enabled = !this.microphoneTrack.enabled;
    await this.broadcastParticipantState();
  }

  async toggleCamera() {
    if (this.activeCall?.isStage) {
      return;
    }

    if (!this.cameraTrack) {
      try {
        await this.prepareLocalMedia(Boolean(this.microphoneTrack), true);
      } catch {
        return;
      }
    }

    if (!this.cameraTrack) {
      return;
    }

    this.cameraTrack.enabled = !this.cameraTrack.enabled;
    await this.replaceOutgoingVideoTrack(this.screenTrack ?? this.cameraTrack);
    await this.broadcastParticipantState();
    this.options.onLocalStream(this.localStream);
  }

  async toggleScreenShare() {
    if (!this.activeCall) {
      return;
    }

    if (this.screenTrack) {
      await this.stopScreenShare();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false
      });
      const track = stream.getVideoTracks()[0] ?? null;
      if (!track) {
        return;
      }

      track.onended = () => {
        void this.stopScreenShare();
      };

      this.screenTrack = track;
      this.setTrack("video", track);
      await this.replaceOutgoingVideoTrack(track);
      await this.broadcastParticipantState();
      this.options.onLocalStream(this.localStream);
    } catch (error) {
      this.options.onError(
        error instanceof Error ? error.message : "Screen share was denied"
      );
    }
  }

  async stopScreenShare() {
    this.screenTrack?.stop();
    this.screenTrack = null;

    if (this.cameraTrack) {
      this.setTrack("video", this.cameraTrack);
      await this.replaceOutgoingVideoTrack(this.cameraTrack);
    } else {
      this.removeLocalTrack("video");
      await this.replaceOutgoingVideoTrack(null);
    }

    await this.broadcastParticipantState();
    this.options.onLocalStream(this.localStream);
  }

  async handleOffer(payload: { callSessionId: string; fromUserId: string; sdp: string }) {
    const peer = await this.createPeerConnection(payload.fromUserId, false);
    await peer.setRemoteDescription({
      type: "offer",
      sdp: payload.sdp
    });
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);

    this.options.socket.emit(socketEventNames.answer, {
      callSessionId: payload.callSessionId,
      targetUserId: payload.fromUserId,
      sdp: answer.sdp
    });
  }

  async handleAnswer(payload: {
    callSessionId: string;
    fromUserId: string;
    sdp: string;
  }) {
    const peer = this.peers.get(payload.fromUserId);
    if (!peer) {
      return;
    }

    await peer.setRemoteDescription({
      type: "answer",
      sdp: payload.sdp
    });
  }

  async handleIceCandidate(payload: {
    fromUserId: string;
    candidate: string;
    sdpMid: string | null;
    sdpMLineIndex: number | null;
  }) {
    const peer = this.peers.get(payload.fromUserId);
    if (!peer) {
      return;
    }

    await peer.addIceCandidate({
      candidate: payload.candidate,
      sdpMid: payload.sdpMid ?? undefined,
      sdpMLineIndex: payload.sdpMLineIndex ?? undefined
    });
  }

  removePeer(userId: string) {
    this.peers.get(userId)?.close();
    this.peers.delete(userId);
    this.remoteStreams.delete(userId);
    this.options.onRemoteStreamRemoved(userId);
  }

  destroy() {
    this.closeAllPeers();
    this.stopAllLocalTracks();
    this.activeCall = null;
  }

  private async prepareLocalMedia(withAudio: boolean, withVideo: boolean) {
    try {
      if (!withAudio && !withVideo) {
        this.options.onLocalStream(this.localStream);
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: withAudio,
        video: withVideo
      });

      const nextAudioTrack = stream.getAudioTracks()[0] ?? null;
      const nextVideoTrack = stream.getVideoTracks()[0] ?? null;

      if (nextAudioTrack) {
        this.microphoneTrack?.stop();
        this.microphoneTrack = nextAudioTrack;
        this.setTrack("audio", nextAudioTrack);
      }

      if (nextVideoTrack) {
        this.cameraTrack?.stop();
        this.cameraTrack = nextVideoTrack;
        this.setTrack("video", nextVideoTrack);
      }

      this.options.onLocalStream(this.localStream);
    } catch (error) {
      this.options.onError(
        error instanceof Error
          ? error.message
          : "Media device permission was denied"
      );
    }
  }

  private setTrack(kind: "audio" | "video", track: MediaStreamTrack) {
    const existingTrack = this.localStream
      .getTracks()
      .find((candidate) => candidate.kind === kind);
    if (existingTrack) {
      this.localStream.removeTrack(existingTrack);
    }
    this.localStream.addTrack(track);
  }

  private removeLocalTrack(kind: "audio" | "video") {
    const existingTrack = this.localStream
      .getTracks()
      .find((candidate) => candidate.kind === kind);
    if (existingTrack) {
      this.localStream.removeTrack(existingTrack);
    }
  }

  private async createPeerConnection(userId: string, createOffer: boolean) {
    const existing = this.peers.get(userId);
    if (existing) {
      return existing;
    }

    const peer = new RTCPeerConnection(this.iceConfig);
    this.peers.set(userId, peer);

    for (const track of this.localStream.getTracks()) {
      peer.addTrack(track, this.localStream);
    }

    peer.onicecandidate = (event) => {
      if (!event.candidate || !this.activeCall?.callSessionId) {
        return;
      }

      this.options.socket.emit(socketEventNames.iceCandidate, {
        callSessionId: this.activeCall.callSessionId,
        targetUserId: userId,
        candidate: event.candidate.candidate,
        sdpMid: event.candidate.sdpMid,
        sdpMLineIndex: event.candidate.sdpMLineIndex
      });
    };

    peer.onicecandidateerror = (event) => {
      console.warn("ICE candidate gathering error", {
        targetUserId: userId,
        address: event.address,
        port: event.port,
        url: event.url,
        errorCode: event.errorCode,
        errorText: event.errorText
      });
    };

    peer.oniceconnectionstatechange = () => {
      if (peer.iceConnectionState === "failed") {
        this.options.onError(`WebRTC ICE failed for ${userId}. TURN relay may be unreachable.`);
      }

      if (peer.iceConnectionState === "disconnected") {
        console.warn("ICE disconnected", { targetUserId: userId });
      }
    };

    peer.ontrack = (event) => {
      const stream = event.streams[0] ?? this.remoteStreams.get(userId) ?? new MediaStream();

      if (!event.streams[0]) {
        stream.addTrack(event.track);
      }

      this.remoteStreams.set(userId, stream);
      this.options.onRemoteStream(userId, stream);
    };

    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "failed") {
        this.options.onError(`Peer connection failed for ${userId}.`);
        this.removePeer(userId);
        return;
      }

      if (peer.connectionState === "closed") {
        this.removePeer(userId);
      }
    };

    if (createOffer && this.activeCall?.callSessionId) {
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      this.options.socket.emit(socketEventNames.offer, {
        callSessionId: this.activeCall.callSessionId,
        targetUserId: userId,
        sdp: offer.sdp
      });
    }

    return peer;
  }

  private async replaceOutgoingVideoTrack(track: MediaStreamTrack | null) {
    await Promise.all(
      Array.from(this.peers.values()).map(async (peer) => {
        const sender = peer
          .getSenders()
          .find((candidate) => candidate.track?.kind === "video");

        if (sender) {
          await sender.replaceTrack(track);
          return;
        }

        if (track) {
          peer.addTrack(track, this.localStream);
        }
      })
    );
  }

  private async broadcastParticipantState() {
    if (!this.activeCall?.callSessionId) {
      return;
    }

    this.options.socket.emit(socketEventNames.participantStateChanged, {
      callSessionId: this.activeCall.callSessionId,
      state: this.getState()
    });
  }

  private stopAllLocalTracks() {
    for (const track of this.localStream.getTracks()) {
      track.stop();
      this.localStream.removeTrack(track);
    }

    this.cameraTrack = null;
    this.microphoneTrack = null;
    this.screenTrack = null;
    this.options.onLocalStream(null);
  }

  private closeAllPeers() {
    for (const [userId, peer] of this.peers.entries()) {
      peer.close();
      this.options.onRemoteStreamRemoved(userId);
    }
    this.peers.clear();
    this.remoteStreams.clear();
  }

  private emitAck<T>(event: string, payload: unknown): Promise<T> {
    return new Promise((resolve, reject) => {
      this.options.socket.emit(
        event,
        payload,
        (response: { ok: boolean; data?: T; error?: string }) => {
          if (!response.ok || !response.data) {
            reject(new Error(response.error ?? `Socket event failed: ${event}`));
            return;
          }

          resolve(response.data);
        }
      );
    });
  }
}
