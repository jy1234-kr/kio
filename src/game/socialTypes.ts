// Shared types for private invite auth, friends, alliances, diplomacy, wars, and WebRTC P2P signaling

export type AccountStatus = 'pending' | 'approved' | 'rejected' | 'banned';
export type AccountRole = 'admin' | 'player';
export type AllianceRole = 'leader' | 'officer' | 'member';
export type DiplomacyStatus = 'neutral' | 'peace' | 'truce' | 'nap' | 'war';

export interface PublicAccount {
  id: number;
  alias: string;
  nationName: string;
  role: AccountRole;
  status: AccountStatus;
  online: boolean;
  lastSeenAt: number;
  createdAt: number;
  allianceId: number | null;
}

export interface InviteRecord {
  id: number;
  label: string;
  tokenHash: string;
  tokenPreview: string; // e.g. last 6 chars for admin reference only
  createdBy: number;
  createdAt: number;
  expiresAt: number | null;
  maxUses: number;
  uses: number;
  revoked: boolean;
}

export interface FriendRequest {
  id: number;
  fromId: number;
  toId: number;
  createdAt: number;
}

export interface AllianceMember {
  accountId: number;
  role: AllianceRole;
  joinedAt: number;
}

export interface AllianceRequest {
  id: number;
  allianceId: number;
  accountId: number;
  kind: 'join' | 'invite';
  createdBy: number;
  createdAt: number;
}

export interface AllianceMessage {
  id: number;
  allianceId: number;
  authorId: number;
  authorAlias: string;
  text: string;
  isAnnouncement: boolean;
  createdAt: number;
}

export interface AllianceSummary {
  id: number;
  name: string;
  tag: string;
  description: string;
  leaderId: number;
  memberCount: number;
  score: number;
  towerCount: number;
  wins: number;
  losses: number;
  draws: number;
  createdAt: number;
  members: AllianceMember[];
  announcement: string;
}

export interface DiplomacyRelation {
  id: number;
  allianceA: number; // always < allianceB
  allianceB: number;
  status: DiplomacyStatus;
  proposedBy: number | null;
  proposedStatus: DiplomacyStatus | null;
  updatedAt: number;
  expiresAt: number | null; // used for truce/nap durations
}

export interface WarRecord {
  id: number;
  attackerAllianceId: number;
  defenderAllianceId: number;
  attackerName: string;
  defenderName: string;
  declaredBy: number;
  startedAt: number;
  endedAt: number | null;
  active: boolean;
  approved: boolean;
  attackerScore: number;
  defenderScore: number;
  winnerAllianceId: number | null;
  reason: string;
}

export interface SocialStatePayload {
  meId: number;
  accounts: PublicAccount[];
  friends: number[]; // accountIds
  incomingFriendRequests: FriendRequest[];
  outgoingFriendRequests: FriendRequest[];
  blocked: number[]; // accountIds
  alliances: AllianceSummary[];
  allianceRequests: AllianceRequest[];
  allianceMessages: AllianceMessage[];
  diplomacy: DiplomacyRelation[];
  wars: WarRecord[];
  // Admin-only fields
  invites?: Omit<InviteRecord, 'tokenHash'>[];
  requireApproval?: boolean;
  quota?: {
    day: string;
    requests: number;
    maxRequests: number;
    writes: number;
    maxWrites: number;
  };
}

export interface AuthMeResponse {
  authenticated: boolean;
  account: PublicAccount | null;
  requireApproval: boolean;
  hasAnyAdmin: boolean;
  error?: string;
}

export interface RtcSignalPayload {
  to: number;
  from: number;
  kind: 'offer' | 'answer' | 'ice';
  data: unknown;
}

export type SocialAction =
  | { type: 'update_profile'; alias?: string; nationName?: string }
  | { type: 'friend_request'; targetId: number }
  | { type: 'friend_accept'; requestId: number }
  | { type: 'friend_reject'; requestId: number }
  | { type: 'friend_remove'; targetId: number }
  | { type: 'block_toggle'; targetId: number; block: boolean }
  | { type: 'alliance_create'; name: string; tag: string; description?: string }
  | { type: 'alliance_join_request'; allianceId: number }
  | { type: 'alliance_invite'; allianceId: number; targetId: number }
  | { type: 'alliance_respond_request'; requestId: number; accept: boolean }
  | { type: 'alliance_leave' }
  | { type: 'alliance_kick'; targetId: number }
  | { type: 'alliance_set_role'; targetId: number; role: AllianceRole }
  | { type: 'alliance_disband' }
  | { type: 'alliance_message'; text: string; isAnnouncement?: boolean }
  | { type: 'diplomacy_propose'; targetAllianceId: number; status: DiplomacyStatus; durationHours?: number }
  | { type: 'diplomacy_respond'; targetAllianceId: number; accept: boolean }
  | { type: 'war_declare'; targetAllianceId: number; reason?: string }
  | { type: 'war_approve'; warId: number }
  | { type: 'war_end'; warId: number };
