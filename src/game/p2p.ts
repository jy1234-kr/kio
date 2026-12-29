// Minimal-DO Hybrid WebRTC P2P Mesh for private class play
// Signaling goes through /ws once per peer; real-time gameplay traffic flows directly P2P.
// If a firewall/symmetric NAT blocks WebRTC, traffic seamlessly falls back to /ws.

import { RtcSignalPayload } from './socialTypes';
import { ClientCommand, GameSnapshot } from './types';

export type P2PMode = 'p2p-host' | 'p2p-peer' | 'relay';

interface P2PMessage {
  kind: 'cmd' | 'snap';
  fromId: number;
  cmd?: ClientCommand;
  snap?: GameSnapshot;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

export interface P2PCallbacks {
  onSignalOut: (signal: Omit<RtcSignalPayload, 'from'>) => void;
  onPeerCommand: (fromId: number, cmd: ClientCommand) => void;
  onPeerSnapshot: (snap: GameSnapshot) => void;
  onModeChange: (mode: P2PMode, peerCount: number) => void;
}

export class P2PMesh {
  private readonly myId: number;
  private readonly cb: P2PCallbacks;
  private peers: Map<number, RTCPeerConnection> = new Map();
  private channels: Map<number, RTCDataChannel> = new Map();
  private onlineIds: number[] = [];
  public hostId: number;
  public mode: P2PMode = 'relay';

  constructor(myId: number, cb: P2PCallbacks) {
    this.myId = myId;
    this.hostId = myId;
    this.cb = cb;
  }

  public isHost(): boolean {
    return this.hostId === this.myId;
  }

  public getOpenPeerCount(): number {
    let n = 0;
    for (const ch of this.channels.values()) {
      if (ch.readyState === 'open') n++;
    }
    return n;
  }

  public hasDirectToHost(): boolean {
    if (this.isHost()) return true;
    const ch = this.channels.get(this.hostId);
    return ch?.readyState === 'open';
  }

  private updateMode(): void {
    const openCount = this.getOpenPeerCount();
    let next: P2PMode = 'relay';
    if (typeof RTCPeerConnection !== 'undefined') {
      if (this.isHost() && openCount > 0) next = 'p2p-host';
      else if (this.isHost() && this.onlineIds.length <= 1) next = 'p2p-host';
      else if (!this.isHost() && this.hasDirectToHost()) next = 'p2p-peer';
    }
    this.mode = next;
    this.cb.onModeChange(next, openCount);
  }

  public syncOnlinePeers(peerIds: number[]): void {
    this.onlineIds = [...new Set(peerIds)].sort((a, b) => a - b);
    this.hostId = this.onlineIds.length > 0 ? this.onlineIds[0] : this.myId;

    // Remove disconnected peers
    const keep = new Set(this.onlineIds);
    for (const [id, pc] of this.peers) {
      if (!keep.has(id)) {
        this.channels.get(id)?.close();
        this.channels.delete(id);
        pc.close();
        this.peers.delete(id);
      }
    }

    if (typeof RTCPeerConnection === 'undefined') {
      this.updateMode();
      return;
    }

    // Deterministic initiation: lower accountId creates the offer to avoid glare
    for (const peerId of this.onlineIds) {
      if (peerId === this.myId) continue;
      if (this.peers.has(peerId)) continue;
      if (this.myId < peerId) {
        void this.initiateConnection(peerId);
      }
    }
    this.updateMode();
  }

  private createPeerConnection(peerId: number): RTCPeerConnection {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.peers.set(peerId, pc);

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.cb.onSignalOut({
          to: peerId,
          kind: 'ice',
          data: ev.candidate.toJSON(),
        });
      }
    };

    pc.ondatachannel = (ev) => {
      this.attachChannel(peerId, ev.channel);
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') {
        this.updateMode();
      }
    };

    return pc;
  }

  private attachChannel(peerId: number, ch: RTCDataChannel): void {
    this.channels.set(peerId, ch);
    ch.onopen = () => this.updateMode();
    ch.onclose = () => this.updateMode();
    ch.onerror = () => this.updateMode();
    ch.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as P2PMessage;
        if (msg.kind === 'cmd' && msg.cmd) {
          this.cb.onPeerCommand(peerId, msg.cmd);
        } else if (msg.kind === 'snap' && msg.snap) {
          this.cb.onPeerSnapshot(msg.snap);
        }
      } catch {
        // Ignore malformed P2P frames
      }
    };
  }

  private async initiateConnection(peerId: number): Promise<void> {
    try {
      const pc = this.createPeerConnection(peerId);
      const ch = pc.createDataChannel('kiomet', { ordered: true });
      this.attachChannel(peerId, ch);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.cb.onSignalOut({ to: peerId, kind: 'offer', data: offer });
    } catch {
      // Fallback to relay seamlessly
      this.updateMode();
    }
  }

  public async handleSignal(signal: RtcSignalPayload): Promise<void> {
    if (typeof RTCPeerConnection === 'undefined') return;
    try {
      let pc = this.peers.get(signal.from);
      if (signal.kind === 'offer') {
        if (!pc) pc = this.createPeerConnection(signal.from);
        await pc.setRemoteDescription(new RTCSessionDescription(signal.data as RTCSessionDescriptionInit));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.cb.onSignalOut({ to: signal.from, kind: 'answer', data: answer });
      } else if (signal.kind === 'answer' && pc) {
        await pc.setRemoteDescription(new RTCSessionDescription(signal.data as RTCSessionDescriptionInit));
      } else if (signal.kind === 'ice' && pc) {
        await pc.addIceCandidate(new RTCIceCandidate(signal.data as RTCIceCandidateInit));
      }
    } catch {
      this.updateMode();
    }
  }

  // Send player command directly to the P2P host (returns true if sent P2P, false if caller should fall back to /ws)
  public sendCommandToHost(cmd: ClientCommand): boolean {
    if (this.isHost()) return false;
    const ch = this.channels.get(this.hostId);
    if (ch && ch.readyState === 'open') {
      const msg: P2PMessage = { kind: 'cmd', fromId: this.myId, cmd };
      ch.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  // Broadcast world snapshot directly P2P from host to connected peers
  public broadcastSnapshot(buildSnap: (peerId: number) => GameSnapshot): number[] {
    const relayedPeers: number[] = [];
    for (const peerId of this.onlineIds) {
      if (peerId === this.myId) continue;
      const ch = this.channels.get(peerId);
      if (ch && ch.readyState === 'open') {
        const msg: P2PMessage = { kind: 'snap', fromId: this.myId, snap: buildSnap(peerId) };
        try {
          ch.send(JSON.stringify(msg));
          continue;
        } catch {
          // Fall through to relay list
        }
      }
      relayedPeers.push(peerId);
    }
    return relayedPeers;
  }

  public destroy(): void {
    for (const ch of this.channels.values()) ch.close();
    for (const pc of this.peers.values()) pc.close();
    this.channels.clear();
    this.peers.clear();
  }
}
