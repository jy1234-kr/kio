// Shared types for private invite auth, friends, alliances, diplomacy, wars, and WebRTC P2P signaling

export type AccountStatus = 'pending' | 'approved' | 'rejected' | 'banned';
export type AccountRole = 'admin' | 'player';
export type AllianceRole = 'leader' | 'officer' | 'member';
export type DiplomacyStatus = 'neutral' | 'peace' | 'truce' | 'nap' | 'war';

import { ActiveWorldRules, MapRegion, NationStatus } from './types';

export interface PublicAccount {
  id: number;
  alias: string;
  nationName: string;
  flagColor?: string;
  nationStatus?: NationStatus;
  mergedIntoId?: number | null;
  pastNames?: string[];
  role: AccountRole;
  status: AccountStatus;
  online: boolean;
  lastSeenAt: number;
  createdAt: number;
  allianceId: number | null;
  hasPin?: boolean;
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

// ===== World History (Chronicle) =====
export type HistoryEventType =
  | 'nation_created'
  | 'first_territory'
  | 'capital_captured'
  | 'merger'
  | 'independence'
  | 'alliance_formed'
  | 'alliance_disbanded'
  | 'war_declared'
  | 'war_ended'
  | 'congress_opened'
  | 'law_passed'
  | 'law_rejected'
  | 'exile_started'
  | 'exile_restored'
  | 'nation_fallen';

export interface WorldHistoryEntry {
  id: number;
  timestamp: number;
  type: HistoryEventType;
  actorAccountIds: number[];
  actorNames: string[];
  territoryId?: number | null;
  territoryLabel?: string;
  summary: string;
  result: string;
}

// ===== Country Merger =====
export type MergerStatus = 'proposed' | 'confirming' | 'completed' | 'rejected' | 'cancelled';

export interface MergerProposal {
  id: number;
  proposerId: number;
  targetId: number;
  proposedName: string;
  proposedFlagColor: string;
  leaderId: number; // representative accountId (proposerId or targetId)
  status: MergerStatus;
  proposerConfirmed: boolean;
  targetConfirmed: boolean;
  createdAt: number;
  completedAt: number | null;
}

export interface MergedNationRecord {
  id: number;
  survivorId: number;
  absorbedId: number;
  survivorPrevName: string;
  absorbedPrevName: string;
  newNationName: string;
  newFlagColor: string;
  transferredTowers: number;
  transferredScore: number;
  mergedAt: number;
}

// ===== World Congress =====
export type LawType =
  | 'war_ban'
  | 'production_rate'
  | 'region_protection'
  | 'passage_rule'
  | 'world_goal'
  | 'diplomatic_sanction';

export type VoteChoice = 'yes' | 'no' | 'abstain';

export interface CongressProposal {
  id: number;
  sessionId: number;
  proposerId: number;
  proposerName: string;
  lawType: LawType;
  title: string;
  description: string;
  params: {
    durationMinutes?: number;
    multiplier?: number;
    region?: MapRegion;
    passageRule?: 'open' | 'closed' | 'normal';
    targetAccountId?: number;
    targetScore?: number;
  };
  threshold: number; // e.g. 0.5 (>50%) or 0.6 (>=60%)
  votes: Record<number, VoteChoice>; // strictly keyed by accountId (1 nation = 1 vote)
  status: 'voting' | 'passed' | 'rejected';
  createdAt: number;
  closesAt: number;
  resolvedAt: number | null;
  resultSummary?: string;
}

export interface CongressSession {
  id: number;
  number: number;
  openedAt: number;
  closesAt: number;
  active: boolean;
  summary: string;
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
  // Extended world systems
  history: WorldHistoryEntry[];
  mergers: MergerProposal[];
  mergedRecords: MergedNationRecord[];
  congressSession: CongressSession | null;
  congressHistory: CongressSession[];
  proposals: CongressProposal[];
  worldRules: ActiveWorldRules;
  nextCongressAt: number;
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
  | { type: 'update_profile'; alias?: string; nationName?: string; flagColor?: string }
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
  | { type: 'war_end'; warId: number }
  // Country Merger
  | { type: 'merger_propose'; targetId: number; proposedName: string; proposedFlagColor: string; leaderId: number }
  | { type: 'merger_respond'; mergerId: number; accept: boolean }
  | { type: 'merger_confirm'; mergerId: number }
  | { type: 'merger_cancel'; mergerId: number }
  | { type: 'nation_independence'; newNationName?: string }
  // Government in Exile
  | { type: 'exile_request_support' }
  | { type: 'exile_set_temp_capital'; towerId: number }
  // World Congress
  | { type: 'congress_convene' }
  | {
      type: 'congress_propose';
      lawType: LawType;
      title: string;
      description?: string;
      params: CongressProposal['params'];
    }
  | { type: 'congress_vote'; proposalId: number; choice: VoteChoice };
