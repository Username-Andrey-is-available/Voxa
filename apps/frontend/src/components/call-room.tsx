"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import type {
  ChannelSummaryDto,
  LiveCallParticipantDto,
  MemberDto
} from "@voxa/shared";

interface CallRoomProps {
  channel: ChannelSummaryDto;
  members: MemberDto[];
  currentUserId: string;
  participants: Record<string, LiveCallParticipantDto>;
  localStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>;
  isBusy: boolean;
  onJoinCall(withVideo: boolean): Promise<void>;
  onLeaveCall(): Promise<void>;
  onToggleMute(): Promise<void>;
  onToggleCamera(): Promise<void>;
  onToggleScreenShare(): Promise<void>;
}

function MediaCard({
  title,
  state,
  stream,
  active,
  muted
}: {
  title: string;
  state: LiveCallParticipantDto["state"];
  stream: MediaStream | null;
  active: boolean;
  muted?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (videoRef.current && stream && stream.getVideoTracks().length > 0) {
      videoRef.current.srcObject = stream;
    }

    if (audioRef.current && stream && stream.getAudioTracks().length > 0) {
      audioRef.current.srcObject = stream;
    }
  }, [stream]);

  const hasVideo =
    Boolean(stream?.getVideoTracks().length) &&
    (state.isCameraEnabled || state.isScreenSharing);

  return (
    <div
      className={clsx(
        "surface soft-border relative overflow-hidden rounded-3xl p-3 shadow-panel transition-all",
        active ? "ring-2 ring-accent" : "ring-1 ring-transparent"
      )}
    >
      <div className="mb-3 flex items-center justify-between text-sm text-ink/70">
        <span className="font-semibold text-ink">{title}</span>
        <span className="flex gap-2">
          <span>{state.isMuted ? "muted" : "live"}</span>
          <span>{state.isScreenSharing ? "screen" : state.isCameraEnabled ? "camera" : "audio"}</span>
        </span>
      </div>
      <div className="relative aspect-video overflow-hidden rounded-2xl bg-sidebar/90 text-panel">
        {hasVideo ? (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted={muted}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-4xl font-semibold uppercase tracking-[0.24em]">
            {title.slice(0, 2)}
          </div>
        )}
        {!muted && <audio ref={audioRef} autoPlay playsInline className="hidden" />}
      </div>
    </div>
  );
}

export function CallRoom({
  channel,
  members,
  currentUserId,
  participants,
  localStream,
  remoteStreams,
  isBusy,
  onJoinCall,
  onLeaveCall,
  onToggleMute,
  onToggleCamera,
  onToggleScreenShare
}: CallRoomProps) {
  const [activeSpeakerId, setActiveSpeakerId] = useState<string | null>(null);

  const localParticipant = participants[currentUserId] ?? {
    userId: currentUserId,
    username: "You",
    socketId: "local",
    joinedAt: new Date().toISOString(),
    state: {
      isMuted: !localStream?.getAudioTracks().some((track) => track.enabled),
      isCameraEnabled: Boolean(localStream?.getVideoTracks().length),
      isScreenSharing: false
    }
  };

  const remoteCards = useMemo(
    () =>
      Object.values(participants).filter((participant) => participant.userId !== currentUserId),
    [currentUserId, participants]
  );

  useEffect(() => {
    const candidates = [
      ...(localStream ? [{ userId: currentUserId, stream: localStream }] : []),
      ...Object.entries(remoteStreams).map(([userId, stream]) => ({ userId, stream }))
    ].filter(({ stream }) => stream.getAudioTracks().length > 0);

    if (candidates.length === 0) {
      setActiveSpeakerId(null);
      return;
    }

    const AudioContextCtor =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) {
      return;
    }

    const audioContext = new AudioContextCtor();
    const analysers = candidates.map(({ userId, stream }) => {
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      return { userId, analyser };
    });

    const sample = new Uint8Array(analysers[0]?.analyser.frequencyBinCount ?? 0);
    const interval = window.setInterval(() => {
      let loudestUserId: string | null = null;
      let loudestLevel = 0;

      for (const entry of analysers) {
        entry.analyser.getByteFrequencyData(sample);
        const average =
          sample.reduce((sum, value) => sum + value, 0) / Math.max(sample.length, 1);
        if (average > loudestLevel) {
          loudestLevel = average;
          loudestUserId = entry.userId;
        }
      }

      setActiveSpeakerId(loudestLevel > 16 ? loudestUserId : null);
    }, 280);

    return () => {
      window.clearInterval(interval);
      for (const entry of analysers) {
        entry.analyser.disconnect();
      }
      void audioContext.close();
    };
  }, [currentUserId, localStream, remoteStreams]);

  const canUseVideo = channel.type === "VOICE";
  const channelMembers = members.filter((member) => member.isOnline);

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="surface soft-border flex items-center justify-between rounded-3xl px-5 py-4 shadow-panel">
        <div>
          <h2 className="m-0 text-xl font-semibold text-ink">{channel.name}</h2>
          <p className="m-0 text-sm text-ink/70">
            {channel.topic ?? "Mesh WebRTC room for up to 6-8 participants"}
          </p>
        </div>
        <div className="flex items-center gap-2 text-sm text-ink/70">
          <span>{channelMembers.length} online</span>
          <span className="rounded-full bg-accentSoft px-3 py-1 text-accent">
            {channel.type}
          </span>
        </div>
      </div>

      <div className="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <div className="grid gap-4 md:grid-cols-2">
            <MediaCard
              title="You"
              state={localParticipant.state}
              stream={localStream}
              active={activeSpeakerId === currentUserId}
              muted
            />
            {remoteCards.map((participant) => (
              <MediaCard
                key={participant.userId}
                title={participant.username}
                state={participant.state}
                stream={remoteStreams[participant.userId] ?? null}
                active={activeSpeakerId === participant.userId}
              />
            ))}
          </div>
        </div>

        <div className="surface soft-border flex flex-col rounded-3xl p-5 shadow-panel">
          <h3 className="m-0 text-lg font-semibold text-ink">Call Controls</h3>
          <p className="mb-5 mt-2 text-sm text-ink/70">
            {channel.type === "STAGE"
              ? "Stage rooms are audio-first in this MVP."
              : "Use audio, video and screen sharing for small rooms."}
          </p>

          {!participants[currentUserId] ? (
            <div className="space-y-3">
              <button
                onClick={() => void onJoinCall(false)}
                disabled={isBusy}
                className="w-full rounded-2xl bg-accent px-4 py-3 font-semibold text-white transition hover:bg-accent/90 disabled:opacity-60"
              >
                Start Call
              </button>
              {canUseVideo && (
                <button
                  onClick={() => void onJoinCall(true)}
                  disabled={isBusy}
                  className="w-full rounded-2xl border border-ink/10 bg-panelStrong px-4 py-3 font-semibold text-ink transition hover:border-accent hover:text-accent disabled:opacity-60"
                >
                  Start With Video
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <button
                onClick={() => void onToggleMute()}
                disabled={isBusy}
                className="w-full rounded-2xl border border-ink/10 bg-panelStrong px-4 py-3 font-semibold text-ink transition hover:border-accent hover:text-accent disabled:opacity-60"
              >
                {localParticipant.state.isMuted ? "Unmute" : "Mute"}
              </button>
              <button
                onClick={() => void onToggleCamera()}
                disabled={isBusy || !canUseVideo}
                className="w-full rounded-2xl border border-ink/10 bg-panelStrong px-4 py-3 font-semibold text-ink transition hover:border-accent hover:text-accent disabled:opacity-40"
              >
                {localParticipant.state.isCameraEnabled ? "Camera Off" : "Camera On"}
              </button>
              <button
                onClick={() => void onToggleScreenShare()}
                disabled={isBusy}
                className="w-full rounded-2xl border border-ink/10 bg-panelStrong px-4 py-3 font-semibold text-ink transition hover:border-accent hover:text-accent disabled:opacity-60"
              >
                {localParticipant.state.isScreenSharing ? "Stop Sharing" : "Share Screen"}
              </button>
              <button
                onClick={() => void onLeaveCall()}
                disabled={isBusy}
                className="w-full rounded-2xl bg-warning px-4 py-3 font-semibold text-white transition hover:bg-warning/90 disabled:opacity-60"
              >
                Leave Call
              </button>
            </div>
          )}

          <div className="mt-6 border-t border-ink/10 pt-4">
            <h4 className="m-0 text-sm font-semibold uppercase tracking-[0.2em] text-ink/60">
              Participants
            </h4>
            <div className="mt-3 space-y-2">
              {Object.values(participants).map((participant) => (
                <div
                  key={participant.userId}
                  className="flex items-center justify-between rounded-2xl bg-panelStrong px-3 py-2 text-sm"
                >
                  <span className="font-medium text-ink">{participant.username}</span>
                  <span className="text-ink/70">
                    {participant.state.isMuted ? "muted" : "speaking"}
                  </span>
                </div>
              ))}
              {Object.keys(participants).length === 0 && (
                <div className="rounded-2xl bg-panelStrong px-3 py-2 text-sm text-ink/70">
                  No active participants yet.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
