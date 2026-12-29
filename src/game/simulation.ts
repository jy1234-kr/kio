// Authoritative Kiomet simulation engine
// Ported from common/src/world.rs, common/src/combatants.rs, common/src/force.rs, server/src/bot.rs

import {
  ALL_TOWER_TYPES,
  ALL_UNITS,
  ChatMessage,
  ClientCommand,
  DeathReason,
  EMP_SECONDS,
  ForceSnapshot,
  GRID_SIZE,
  GameEvent,
  GameSnapshot,
  INFINITE_DAMAGE,
  MANY_UNITS,
  MAX_PATH_ROADS,
  PlayerSnapshot,
  SPAWNABLE_TOWER_TYPES,
  TICKS_PER_SECOND,
  TOWER_SPECS,
  TowerSnapshot,
  TowerType,
  UNIT_STATS,
  UnitType,
  UnitsMap,
  forceSpeed,
  getTowerNeighbors,
  getTowerRangedDamage,
  getTowerRangedDistance,
  hasPrerequisites,
  isUnitMobile,
  progressRequired,
  speedToProgressPerTick,
  totalUnits,
  towerBaseType,
  towerDistance,
  towerIdFromXY,
  towerUpgrades,
  towerWorldPos,
  towerXYFromId,
  unitDamage,
  unitField,
  unitSpeed,
} from './types';

const BOT_NAMES = [
  'Atlas', 'Valkyrie', 'Citadel', 'Orion', 'Kestrel', 'Bastion',
  'Zephyr', 'Ironclad', 'Sovereign', 'Tempest', 'Aegis', 'Meridian',
  'Vanguard', 'Solstice', 'Obsidian', 'Stratos', 'Polaris', 'Halcyon',
  'Sentinel', 'Dominion', 'Cinder', 'Nimbus', 'Monolith', 'Corsair',
];

interface InternalTower {
  id: number;
  type: TowerType;
  ownerId: number | null;
  units: UnitsMap;
  supply: number[] | null;
  empTicks: number;
  genCounters: Partial<Record<UnitType, number>>;
}

interface InternalForce {
  id: number;
  ownerId: number | null;
  path: number[]; // path[0] is current source, path[1] is current destination
  progress: number;
  required: number;
  units: UnitsMap;
  fuel: number;
}

interface InternalPlayer {
  id: number;
  alias: string;
  nationName: string;
  score: number;
  alive: boolean;
  isBot: boolean;
  online: boolean;
  deathReason: DeathReason | null;
  towers: Set<number>;
  towerCounts: Partial<Record<TowerType, number>>;
  kingTowerId: number | null;
  allies: Set<number>;
  outgoingAllies: Set<number>;
  ambition: number;
  warTargetId: number | null;
  warTicks: number;
  quitTicks: number;
}

export interface SerializedWorld {
  tick: number;
  nextPlayerId: number;
  nextForceId: number;
  nextChatId: number;
  nextEventId: number;
  lastTickAt: number;
  players: {
    id: number;
    alias: string;
    nationName: string;
    score: number;
    alive: boolean;
    deathReason: DeathReason | null;
    allies: number[];
    outgoingAllies: number[];
  }[];
  // Compact: only store towers that are owned, upgraded from base type, have supply lines, EMP, or modified units
  towers: {
    id: number;
    type: TowerType;
    ownerId: number | null;
    units: UnitsMap;
    supply: number[] | null;
    empTicks: number;
    genCounters: Partial<Record<UnitType, number>>;
  }[];
  forces: InternalForce[];
  chat: ChatMessage[];
}

interface CombatOutcome {
  winner: 'attacker' | 'defender' | null;
  nuked: boolean;
  shelled: boolean;
  emped: 'attacker' | 'defender' | null;
  attackerLostRuler: UnitType | null;
  defenderLostRuler: UnitType | null;
}

function cloneUnits(u: UnitsMap): UnitsMap {
  const out: UnitsMap = {};
  for (const k of ALL_UNITS) {
    const v = u[k] ?? 0;
    if (v > 0) out[k] = v;
  }
  return out;
}

function pickHighestPriorityUnit(units: UnitsMap): UnitType | null {
  // Exact Kiomet order: Ruler fights last; Shield absorbs first; then single-use / strong air / surface
  const order: UnitType[] = [
    'Shield', 'Nuke', 'Emp', 'Shell',
    'Fighter', 'Bomber', 'Chopper', 'Tank', 'Soldier', 'Ruler',
  ];
  for (const u of order) {
    if ((units[u] ?? 0) > 0) return u;
  }
  return null;
}

function resolveCombat(
  attackerUnits: UnitsMap,
  defenderUnits: UnitsMap,
  defenderTowerType: TowerType | null
): CombatOutcome {
  const outcome: CombatOutcome = {
    winner: null,
    nuked: false,
    shelled: false,
    emped: null,
    attackerLostRuler: null,
    defenderLostRuler: null,
  };

  // Shields are not used offensively against towers
  if (defenderTowerType !== null) {
    delete attackerUnits.Shield;
  }

  // Handle EMP first
  if ((attackerUnits.Emp ?? 0) > 0) {
    attackerUnits.Emp = (attackerUnits.Emp ?? 0) - 1;
    if ((attackerUnits.Emp ?? 0) <= 0) delete attackerUnits.Emp;
    outcome.emped = 'attacker';
    if (defenderTowerType !== null) {
      // Clear defender shields when EMP lands on a tower? In Kiomet EMP disables generation/actions.
      return { ...outcome, winner: null };
    }
  }

  // Handle Nukes
  if ((attackerUnits.Nuke ?? 0) > 0) {
    const nukes = attackerUnits.Nuke ?? 0;
    delete attackerUnits.Nuke;
    outcome.nuked = true;
    let nukePower =
      defenderTowerType !== null
        ? nukes * getTowerRangedDamage(defenderTowerType, INFINITE_DAMAGE)
        : nukes * INFINITE_DAMAGE;

    if (defenderTowerType !== null) {
      // Nuke damages shields first, then other units, then ruler
      const order: UnitType[] = ['Shield', 'Soldier', 'Tank', 'Fighter', 'Bomber', 'Chopper', 'Shell', 'Emp', 'Nuke', 'Ruler'];
      for (const u of order) {
        const count = defenderUnits[u] ?? 0;
        if (count <= 0) continue;
        if (nukePower >= count * 10 || (u !== 'Shield' && nukePower >= INFINITE_DAMAGE / 4)) {
          delete defenderUnits[u];
          nukePower -= count * (u === 'Shield' ? 1 : 3);
          if (u === 'Ruler') outcome.defenderLostRuler = 'Nuke';
        } else {
          const killed = Math.min(count, Math.max(1, Math.floor(nukePower)));
          defenderUnits[u] = count - killed;
          if (defenderUnits[u]! <= 0) {
            delete defenderUnits[u];
            if (u === 'Ruler') outcome.defenderLostRuler = 'Nuke';
          }
          nukePower -= killed;
        }
        if (nukePower <= 0) break;
      }
      // If defender still has shields/units, defender holds; else stalemate (nuke doesn't capture)
      return { ...outcome, winner: totalUnits(defenderUnits) > 0 ? 'defender' : null };
    }
  }

  // Handle Shells
  if ((attackerUnits.Shell ?? 0) > 0) {
    const shells = attackerUnits.Shell ?? 0;
    delete attackerUnits.Shell;
    outcome.shelled = true;
    let dmg = shells * (defenderTowerType ? Math.max(1, getTowerRangedDamage(defenderTowerType, 3)) : 3);
    const order: UnitType[] = ['Shield', 'Soldier', 'Tank', 'Fighter', 'Bomber', 'Chopper', 'Shell', 'Ruler'];
    for (const u of order) {
      const count = defenderUnits[u] ?? 0;
      if (count <= 0 || dmg <= 0) continue;
      const killed = Math.min(count, dmg);
      defenderUnits[u] = count - killed;
      if (defenderUnits[u]! <= 0) {
        delete defenderUnits[u];
        if (u === 'Ruler') outcome.defenderLostRuler = 'Shell';
      }
      dmg -= killed;
    }
    if (defenderTowerType !== null) {
      return { ...outcome, winner: totalUnits(defenderUnits) > 0 ? 'defender' : null };
    }
  }

  // Standard unit-vs-unit combat loop
  let attackerHp = 0;
  let defenderHp = 0;
  let curAtt: UnitType | null = null;
  let curDef: UnitType | null = null;
  let safety = 1000;

  while (safety-- > 0) {
    if (!curAtt) {
      curAtt = pickHighestPriorityUnit(attackerUnits);
      if (curAtt) {
        attackerUnits[curAtt] = (attackerUnits[curAtt] ?? 0) - 1;
        if (attackerUnits[curAtt]! <= 0) delete attackerUnits[curAtt];
        attackerHp = 1;
      }
    }
    if (!curDef) {
      curDef = pickHighestPriorityUnit(defenderUnits);
      if (curDef) {
        defenderUnits[curDef] = (defenderUnits[curDef] ?? 0) - 1;
        if (defenderUnits[curDef]! <= 0) delete defenderUnits[curDef];
        defenderHp = 1;
      }
    }
    if (!curAtt || !curDef) {
      // Put surviving active unit back
      if (curAtt) attackerUnits[curAtt] = (attackerUnits[curAtt] ?? 0) + 1;
      if (curDef) defenderUnits[curDef] = (defenderUnits[curDef] ?? 0) + 1;
      break;
    }

    const attAnyAir = Boolean((attackerUnits.Fighter ?? 0) + (attackerUnits.Bomber ?? 0) + (attackerUnits.Chopper ?? 0));
    const defAnyAir = Boolean((defenderUnits.Fighter ?? 0) + (defenderUnits.Bomber ?? 0) + (defenderUnits.Chopper ?? 0));
    const attField = unitField(curAtt, false, true, attAnyAir);
    const defField = unitField(curDef, false, defenderTowerType === null, defAnyAir);

    const aDmg = unitDamage(curAtt, attField, defField);
    const dDmg = unitDamage(curDef, defField, attField);

    // Exchange blows: damage spills over in favor of stronger unit
    if (aDmg > dDmg) {
      const killedDef = curDef;
      if (killedDef === 'Ruler') outcome.defenderLostRuler = curAtt;
      curDef = null;
      defenderHp = 0;
      // Attacker carries remaining hits to next defenders (like Kiomet's Tank 3 / Bomber 5)
      let extra = aDmg - dDmg;
      while (extra > 0) {
        const nextDef = pickHighestPriorityUnit(defenderUnits);
        if (!nextDef) break;
        defenderUnits[nextDef] = (defenderUnits[nextDef] ?? 0) - 1;
        if (defenderUnits[nextDef]! <= 0) delete defenderUnits[nextDef];
        if (nextDef === 'Ruler') outcome.defenderLostRuler = curAtt;
        extra -= 1;
      }
    } else if (dDmg > aDmg) {
      const killedAtt = curAtt;
      if (killedAtt === 'Ruler') outcome.attackerLostRuler = curDef;
      curAtt = null;
      attackerHp = 0;
      let extra = dDmg - aDmg;
      while (extra > 0) {
        const nextAtt = pickHighestPriorityUnit(attackerUnits);
        if (!nextAtt) break;
        attackerUnits[nextAtt] = (attackerUnits[nextAtt] ?? 0) - 1;
        if (attackerUnits[nextAtt]! <= 0) delete attackerUnits[nextAtt];
        if (nextAtt === 'Ruler') outcome.attackerLostRuler = curDef;
        extra -= 1;
      }
    } else {
      if (curDef === 'Ruler') outcome.defenderLostRuler = curAtt;
      if (curAtt === 'Ruler') outcome.attackerLostRuler = curDef;
      curAtt = null;
      curDef = null;
      attackerHp = 0;
      defenderHp = 0;
    }

    // Use hp vars to avoid lint warning
    void attackerHp;
    void defenderHp;
  }

  const attLeft = totalUnits(attackerUnits);
  const defLeft = totalUnits(defenderUnits);
  if (attLeft > 0 && defLeft === 0) outcome.winner = 'attacker';
  else if (defLeft > 0 && attLeft === 0) outcome.winner = 'defender';
  else outcome.winner = null;

  return outcome;
}

export class KiometWorld {
  public tick = 0;
  private nextPlayerId = 1;
  private nextForceId = 1;
  private nextChatId = 1;
  private nextEventId = 1;

  public towers: InternalTower[] = [];
  public neighbors: number[][] = [];
  public forces: Map<number, InternalForce> = new Map();
  public players: Map<number, InternalPlayer> = new Map();
  public chat: ChatMessage[] = [];
  public recentEvents: { tick: number; event: GameEvent }[] = [];

  public lastTickAt: number = Date.now();
  // Strictly human-only world (no AI bots)
  private readonly MIN_BOTS = 0;

  // Pluggable diplomacy & war hooks (injected by server.ts / Cloudflare DO / P2P host)
  public getRelation?: (a: number, b: number) => 'self' | 'ally' | 'peace' | 'truce' | 'nap' | 'war' | 'neutral';
  public onWarScore?: (attackerId: number, defenderId: number | null, points: number) => void;
  public onImportantChange?: () => void;

  constructor() {
    const total = GRID_SIZE * GRID_SIZE;
    for (let id = 0; id < total; id++) {
      this.towers.push({
        id,
        type: towerBaseType(id),
        ownerId: null,
        units: {},
        supply: null,
        empTicks: 0,
        genCounters: {},
      });
      this.neighbors.push(getTowerNeighbors(id));
    }

    // Seed neutral garrisons lightly across map for interesting human expansion
    for (let id = 0; id < total; id++) {
      const h = (id * 2654435761) >>> 0;
      if (h % 3 === 0) {
        this.towers[id].units.Soldier = 1;
      } else if (h % 5 === 0) {
        this.towers[id].units.Shield = 1;
      }
    }
    void BOT_NAMES;
  }

  private pushEvent(event: Omit<GameEvent, 'id'>): void {
    this.recentEvents.push({
      tick: this.tick,
      event: { ...event, id: this.nextEventId++ },
    });
    if (this.recentEvents.length > 60) {
      this.recentEvents.shift();
    }
  }

  public pushChat(alias: string, text: string, ownerId: number, system = false): void {
    const clean = text.trim().slice(0, 140);
    if (!clean) return;
    this.chat.push({
      id: this.nextChatId++,
      alias,
      text: clean,
      ownerId,
      system,
    });
    if (this.chat.length > 40) {
      this.chat.shift();
    }
  }

  // Ensures a persistent player entry linked 1:1 to a permanent accountId
  public ensureAccountPlayer(accountId: number, alias: string, nationName: string): InternalPlayer {
    let p = this.players.get(accountId);
    if (!p) {
      p = {
        id: accountId,
        alias,
        nationName,
        score: 0,
        alive: false,
        isBot: false,
        online: true,
        deathReason: null,
        towers: new Set(),
        towerCounts: {},
        kingTowerId: null,
        allies: new Set(),
        outgoingAllies: new Set(),
        ambition: 0,
        warTargetId: null,
        warTicks: 0,
        quitTicks: 0,
      };
      this.players.set(accountId, p);
      if (accountId >= this.nextPlayerId) this.nextPlayerId = accountId + 1;
    } else {
      p.alias = alias;
      p.nationName = nationName;
    }
    return p;
  }

  public setPlayerOnline(playerId: number, online: boolean): void {
    const p = this.players.get(playerId);
    if (p) p.online = online;
  }

  public createHumanPlayer(): number {
    const id = this.nextPlayerId++;
    this.ensureAccountPlayer(id, 'Player', '공화국');
    return id;
  }

  // Legacy helper kept for API compatibility — marks offline instead of deleting nations!
  public removePlayer(playerId: number): void {
    this.setPlayerOnline(playerId, false);
  }

  private createBot(): number {
    // AI bots are disabled in this human-only private class server
    return -1;
  }

  private isSpawnable(towerId: number): boolean {
    const t = this.towers[towerId];
    if (!t || t.ownerId !== null) return false;
    const [x, y] = towerXYFromId(towerId);
    if (x < 3 || y < 3 || x >= GRID_SIZE - 3 || y >= GRID_SIZE - 3) return false;
    // Check immediate neighbors aren't already owned (give players breathing room)
    for (const nid of this.neighbors[towerId]) {
      if (this.towers[nid].ownerId !== null) return false;
    }
    return true;
  }

  public spawnPlayer(playerId: number, alias: string): boolean {
    const p = this.players.get(playerId);
    if (!p) return false;
    if (p.alive) return true;

    const cleanAlias = (alias.trim() || (p.isBot ? 'Bot' : 'Commander')).slice(0, 18);
    p.alias = cleanAlias;

    const center = GRID_SIZE / 2;
    let chosen: number | null = null;
    for (let attempt = 0; attempt < 2000; attempt++) {
      const r = 3 + Math.floor(attempt / 80) + Math.random() * (6 + attempt / 100);
      const angle = Math.random() * Math.PI * 2;
      const x = Math.max(3, Math.min(GRID_SIZE - 4, Math.round(center + Math.cos(angle) * r)));
      const y = Math.max(3, Math.min(GRID_SIZE - 4, Math.round(center + Math.sin(angle) * r)));
      const id = towerIdFromXY(x, y);
      if (this.isSpawnable(id)) {
        chosen = id;
        break;
      }
    }

    if (chosen === null) {
      // Fallback: pick any unowned tower
      for (const t of this.towers) {
        if (t.ownerId === null) {
          chosen = t.id;
          break;
        }
      }
    }
    if (chosen === null) return false;

    p.alive = true;
    p.score = 0;
    p.deathReason = null;
    p.towers.clear();
    p.towerCounts = {};
    p.allies.clear();
    p.outgoingAllies.clear();

    // Give starter Barracks (with King + Soldiers + Shield) and 1 adjacent Village
    const startTower = this.towers[chosen];
    startTower.type = 'Barracks';
    startTower.ownerId = playerId;
    startTower.empTicks = 0;
    startTower.supply = null;
    startTower.units = { Ruler: 1, Soldier: 6, Shield: 6 };
    startTower.genCounters = {};
    p.towers.add(chosen);
    p.towerCounts.Barracks = 1;
    p.kingTowerId = chosen;

    // Claim 2 neighbor towers to form a small starter country like Kiomet
    let claimed = 0;
    for (const nid of this.neighbors[chosen]) {
      const nt = this.towers[nid];
      if (nt.ownerId === null) {
        nt.ownerId = playerId;
        nt.type = claimed === 0 ? 'Village' : 'Mine';
        nt.units = { Soldier: 3, Shield: 3 };
        nt.supply = null;
        nt.empTicks = 0;
        nt.genCounters = {};
        p.towers.add(nid);
        p.towerCounts[nt.type] = (p.towerCounts[nt.type] ?? 0) + 1;
        claimed++;
        if (claimed >= 2) break;
      }
    }

    const [wx, wy] = towerWorldPos(chosen);
    this.pushEvent({ kind: 'capture', x: wx, y: wy, playerId });
    return true;
  }

  private recountPlayerTowers(playerId: number): void {
    const p = this.players.get(playerId);
    if (!p) return;
    p.towerCounts = {};
    p.kingTowerId = null;
    for (const tid of p.towers) {
      const t = this.towers[tid];
      if (t.ownerId !== playerId) {
        p.towers.delete(tid);
        continue;
      }
      p.towerCounts[t.type] = (p.towerCounts[t.type] ?? 0) + 1;
      if ((t.units.Ruler ?? 0) > 0) {
        p.kingTowerId = tid;
      }
    }
  }

  private setTowerOwner(tower: InternalTower, newOwnerId: number | null): void {
    const oldOwnerId = tower.ownerId;
    if (oldOwnerId === newOwnerId) return;

    if (oldOwnerId !== null) {
      const oldP = this.players.get(oldOwnerId);
      if (oldP) {
        oldP.towers.delete(tower.id);
        this.recountPlayerTowers(oldOwnerId);
      }
    }
    tower.ownerId = newOwnerId;
    tower.supply = null;
    if (newOwnerId !== null) {
      const newP = this.players.get(newOwnerId);
      if (newP) {
        newP.towers.add(tower.id);
        this.recountPlayerTowers(newOwnerId);
      }
    }
  }

  private killPlayer(
    playerId: number,
    killerId: number | null,
    unit: UnitType,
    silent = false
  ): void {
    const p = this.players.get(playerId);
    if (!p) return;
    const wasAlive = p.alive;
    p.alive = false;
    p.kingTowerId = null;
    const killer = killerId !== null ? this.players.get(killerId) : undefined;
    p.deathReason = {
      killerAlias: killer?.alias ?? null,
      unit,
    };

    // Release alliances
    for (const allyId of p.allies) {
      const ally = this.players.get(allyId);
      ally?.allies.delete(playerId);
      ally?.outgoingAllies.delete(playerId);
    }
    p.allies.clear();
    p.outgoingAllies.clear();

    // Release towers to neutral gray (leaving small neutral garrison)
    for (const tid of [...p.towers]) {
      const t = this.towers[tid];
      t.ownerId = null;
      t.supply = null;
      delete t.units.Ruler;
      const keep = Math.min(2, t.units.Soldier ?? 0);
      t.units = keep > 0 ? { Soldier: keep } : {};
    }
    p.towers.clear();
    p.towerCounts = {};

    // Remove player forces
    for (const [fid, f] of this.forces) {
      if (f.ownerId === playerId) this.forces.delete(fid);
    }

    if (wasAlive && !silent && !p.isBot) {
      const msg = `${p.alias}'s King was killed by ${killer?.alias ?? 'neutral'}'s ${unit}!`;
      this.pushChat('System', msg, 0, true);
    }
  }

  public areAllied(a: number | null, b: number | null): boolean {
    if (a === null || b === null) return false;
    if (a === b) return true;
    if (this.getRelation) {
      const rel = this.getRelation(a, b);
      if (rel === 'ally' || rel === 'nap' || rel === 'truce' || rel === 'self') return true;
      if (rel === 'war') return false;
    }
    return this.players.get(a)?.allies.has(b) ?? false;
  }

  public handleCommand(playerId: number, cmd: ClientCommand): void {
    const p = this.players.get(playerId);
    if (!p) return;

    switch (cmd.type) {
      case 'spawn': {
        this.spawnPlayer(playerId, cmd.alias);
        return;
      }
      case 'chat': {
        this.pushChat(p.alias, cmd.text, playerId);
        return;
      }
      case 'move': {
        if (!p.alive || cmd.path.length < 2) return;
        // Keep the King (capital) safely inside unless the player explicitly chooses to move it
        this.dispatchForce(playerId, cmd.path, !cmd.moveKing);
        return;
      }
      case 'supply': {
        if (!p.alive) return;
        const tower = this.towers[cmd.from];
        if (!tower || tower.ownerId !== playerId) return;
        if (!cmd.path || cmd.path.length < 2) {
          tower.supply = null;
          return;
        }
        // Toggle off if identical supply line sent again
        if (
          tower.supply &&
          tower.supply.length === cmd.path.length &&
          tower.supply.every((v, i) => v === cmd.path![i])
        ) {
          tower.supply = null;
          return;
        }
        if (this.validatePath(cmd.path, tower.type)) {
          tower.supply = cmd.path.slice(0, MAX_PATH_ROADS + 1);
        }
        return;
      }
      case 'clear_all_supplies': {
        if (!p.alive) return;
        for (const tid of p.towers) {
          this.towers[tid].supply = null;
        }
        return;
      }
      case 'upgrade': {
        if (!p.alive) return;
        this.tryUpgradeTower(playerId, cmd.towerId, cmd.towerType);
        return;
      }
      case 'alliance': {
        if (!p.alive || cmd.targetId === playerId) return;
        this.handleAlliance(playerId, cmd.targetId, cmd.breakAlliance);
        return;
      }
    }
  }

  private handleAlliance(fromId: number, targetId: number, breakAlliance: boolean): void {
    const a = this.players.get(fromId);
    const b = this.players.get(targetId);
    if (!a || !b || !a.alive || !b.alive) return;

    if (breakAlliance) {
      a.allies.delete(targetId);
      b.allies.delete(fromId);
      a.outgoingAllies.delete(targetId);
      if (!a.isBot && !b.isBot) {
        this.pushChat('System', `${a.alias} broke alliance with ${b.alias}.`, 0, true);
      }
      return;
    }

    if (a.allies.has(targetId)) return;

    // Bots accept alliances fairly readily if not at war with sender
    if (b.isBot && b.warTargetId !== fromId && Math.random() < 0.75) {
      a.allies.add(targetId);
      b.allies.add(fromId);
      a.outgoingAllies.delete(targetId);
      b.outgoingAllies.delete(fromId);
      return;
    }

    // Check mutual request
    if (b.outgoingAllies.has(fromId)) {
      a.allies.add(targetId);
      b.allies.add(fromId);
      a.outgoingAllies.delete(targetId);
      b.outgoingAllies.delete(fromId);
      this.pushChat('System', `${a.alias} and ${b.alias} formed an alliance!`, 0, true);
    } else {
      a.outgoingAllies.add(targetId);
    }
  }

  private tryUpgradeTower(playerId: number, towerId: number, targetType: TowerType): boolean {
    const p = this.players.get(playerId);
    const tower = this.towers[towerId];
    if (!p || !tower || tower.ownerId !== playerId || tower.empTicks > 0) return false;
    if (!towerUpgrades(tower.type).includes(targetType)) return false;

    const spec = TOWER_SPECS[targetType];
    const shields = tower.units.Shield ?? 0;
    if (shields < spec.upgradeCostShield) return false;
    if (!hasPrerequisites(targetType, p.towerCounts)) return false;

    // Deduct shield cost & upgrade
    tower.units.Shield = shields - spec.upgradeCostShield;
    if (tower.units.Shield <= 0) delete tower.units.Shield;
    tower.type = targetType;
    tower.genCounters = {};
    this.recountPlayerTowers(playerId);

    const [wx, wy] = towerWorldPos(towerId);
    this.pushEvent({ kind: 'upgrade', x: wx, y: wy, playerId });
    return true;
  }

  private validatePath(path: number[], sourceType: TowerType): boolean {
    if (path.length < 2) return false;
    if (path.length > MAX_PATH_ROADS + 1) return false;
    const rangedDist = getTowerRangedDistance(sourceType);
    if (rangedDist !== null && path.length === 2) {
      return towerDistance(path[0], path[1]) <= rangedDist + 0.5;
    }
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i];
      const b = path[i + 1];
      if (!this.neighbors[a]?.includes(b)) return false;
    }
    return true;
  }

  private extractDispatchUnits(tower: InternalTower): UnitsMap {
    const out: UnitsMap = {};
    for (const u of ALL_UNITS) {
      const c = tower.units[u] ?? 0;
      if (c <= 0) continue;
      if (!isUnitMobile(u, tower.type)) continue;
      // Leave 1 shield if projector? No, projectors send mobile shields!
      // For ranged towers, send only 1 projectile at a time
      if (UNIT_STATS[u].range) {
        out[u] = 1;
        tower.units[u] = c - 1;
        if (tower.units[u]! <= 0) delete tower.units[u];
        return out;
      }
      out[u] = c;
      delete tower.units[u];
    }
    return out;
  }

  public dispatchForce(playerId: number, path: number[], onlyMobileNonRuler = false): boolean {
    const source = this.towers[path[0]];
    if (!source || source.ownerId !== playerId || source.empTicks > 0) return false;
    if (!this.validatePath(path, source.type)) return false;

    let units: UnitsMap;
    if (onlyMobileNonRuler) {
      units = {};
      for (const u of ALL_UNITS) {
        if (u === 'Ruler') continue;
        const c = source.units[u] ?? 0;
        if (c > 0 && isUnitMobile(u, source.type)) {
          if (UNIT_STATS[u].range) {
            units[u] = 1;
            source.units[u] = c - 1;
            if (source.units[u]! <= 0) delete source.units[u];
            break;
          }
          units[u] = c;
          delete source.units[u];
        }
      }
    } else {
      units = this.extractDispatchUnits(source);
    }

    if (totalUnits(units) === 0) return false;

    // If sending Ruler directly to own tower, check update king tracking later
    const from = path[0];
    const to = path[1];
    this.forces.set(this.nextForceId++, {
      id: this.nextForceId - 1,
      ownerId: playerId,
      path: path.slice(0, MAX_PATH_ROADS + 1),
      progress: 0,
      required: progressRequired(from, to),
      units,
      fuel: 18,
    });
    return true;
  }

  private addUnitsToTower(tower: InternalTower, incoming: UnitsMap): void {
    const cap = TOWER_SPECS[tower.type].capacity;
    for (const u of ALL_UNITS) {
      const add = incoming[u] ?? 0;
      if (add <= 0) continue;
      const maxCap = (cap[u] ?? 0) + UNIT_STATS[u].maxOverflow;
      const cur = tower.units[u] ?? 0;
      tower.units[u] = Math.min(maxCap, cur + add);
    }
  }

  public step(): void {
    this.tick++;
    this.lastTickAt = Date.now();
    void this.MIN_BOTS;
    void this.createBot;

    // 1. Tower generation & EMP countdown & score accumulation
    for (const tower of this.towers) {
      if (tower.ownerId === null) continue;
      const owner = this.players.get(tower.ownerId);
      if (!owner || !owner.alive) continue;

      if (tower.empTicks > 0) {
        tower.empTicks--;
        continue;
      }

      const spec = TOWER_SPECS[tower.type];

      // Add score every second (4 ticks)
      if (this.tick % TICKS_PER_SECOND === 0) {
        owner.score += spec.scoreWeight;
      }

      // Generate units (note: towers occupied by a King pause non-shield generation? Wait: allow shield + keep game moving!)
      for (const [u, secs] of Object.entries(spec.generateSecs) as [UnitType, number][]) {
        const cap = spec.capacity[u] ?? 0;
        const cur = tower.units[u] ?? 0;
        if (cur >= cap) {
          tower.genCounters[u] = 0;
          continue;
        }
        const neededTicks = secs * TICKS_PER_SECOND;
        const nextCount = (tower.genCounters[u] ?? 0) + 1;
        if (nextCount >= neededTicks) {
          tower.units[u] = cur + 1;
          tower.genCounters[u] = 0;
        } else {
          tower.genCounters[u] = nextCount;
        }
      }

      // Auto-send along supply lines (do not auto-send King!)
      if (tower.supply && tower.supply.length >= 2) {
        const hasMobile = ALL_UNITS.some(
          (u) => u !== 'Ruler' && (tower.units[u] ?? 0) > 0 && isUnitMobile(u, tower.type)
        );
        // Batch slightly so supply lines send tidy squads instead of 1-by-1 spam
        const mobileSum = MANY_UNITS.reduce((acc, u) => acc + (tower.units[u] ?? 0), 0);
        const shouldSend =
          hasMobile &&
          (mobileSum >= 2 ||
            (tower.units.Shield ?? 0) >= 3 && tower.type === 'Projector' ||
            (tower.units.Nuke ?? 0) > 0 ||
            (tower.units.Emp ?? 0) > 0 ||
            (tower.units.Shell ?? 0) > 0);
        if (shouldSend) {
          this.dispatchForce(tower.ownerId, tower.supply, true);
        }
      }
    }

    // 2. Advance moving forces and resolve mid-air collisions & arrivals
    const arriving: InternalForce[] = [];
    for (const force of this.forces.values()) {
      const spd = speedToProgressPerTick(forceSpeed(force.units));
      force.progress += spd;
      if (force.progress >= force.required) {
        arriving.push(force);
      }
    }

    // Check head-on collisions on same edge
    const removed = new Set<number>();
    const byEdge = new Map<string, InternalForce[]>();
    for (const f of this.forces.values()) {
      const a = f.path[0];
      const b = f.path[1];
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      let list = byEdge.get(key);
      if (!list) {
        list = [];
        byEdge.set(key, list);
      }
      list.push(f);
    }
    for (const list of byEdge.values()) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        if (removed.has(a.id)) continue;
        for (let j = i + 1; j < list.length; j++) {
          const b = list[j];
          if (removed.has(b.id)) continue;
          if (a.path[0] === b.path[1] && a.path[1] === b.path[0]) {
            if (this.areAllied(a.ownerId, b.ownerId)) continue;
            const progA = a.progress / a.required;
            const progB = b.progress / b.required;
            if (progA + progB >= 1.0) {
              const res = resolveCombat(a.units, b.units, null);
              if (res.attackerLostRuler && a.ownerId !== null) {
                this.killPlayer(a.ownerId, b.ownerId, res.attackerLostRuler);
              }
              if (res.defenderLostRuler && b.ownerId !== null) {
                this.killPlayer(b.ownerId, a.ownerId, res.defenderLostRuler);
              }
              if (res.nuked || res.shelled) {
                const [ax, ay] = towerWorldPos(a.path[0]);
                const [bx, by] = towerWorldPos(a.path[1]);
                this.pushEvent({
                  kind: res.nuked ? 'nuke' : 'shell',
                  x: ax + (bx - ax) * progA,
                  y: ay + (by - ay) * progA,
                });
              }
              if (totalUnits(a.units) === 0) {
                removed.add(a.id);
                this.forces.delete(a.id);
              }
              if (totalUnits(b.units) === 0) {
                removed.add(b.id);
                this.forces.delete(b.id);
              }
            }
          }
        }
      }
    }

    // Process arrivals
    for (const force of arriving) {
      if (removed.has(force.id)) continue;
      this.forces.delete(force.id);
      const destId = force.path[1];
      const tower = this.towers[destId];
      if (!tower) continue;
      const [wx, wy] = towerWorldPos(destId);

      // Friendly, allied, or treaty-protected arrival
      if (tower.ownerId !== null && force.ownerId !== null && this.areAllied(force.ownerId, tower.ownerId)) {
        const rel = this.getRelation ? this.getRelation(force.ownerId, tower.ownerId) : (tower.ownerId === force.ownerId ? 'self' : 'ally');
        if (rel === 'nap' || rel === 'truce') {
          // Return units safely to origin tower (treaty active — cannot attack or donate)
          const origin = this.towers[force.path[0]];
          if (origin && origin.ownerId === force.ownerId) {
            this.addUnitsToTower(origin, force.units);
          }
          continue;
        }
        const remainingPath = force.path.slice(1);
        const continuing = remainingPath.length >= 2 && force.fuel > 0;
        if (continuing && tower.ownerId === force.ownerId) {
          force.path = remainingPath;
          force.progress = 0;
          force.required = progressRequired(remainingPath[0], remainingPath[1]);
          force.fuel--;
          this.forces.set(force.id, force);
        } else {
          this.addUnitsToTower(tower, force.units);
          if (tower.ownerId !== null) this.recountPlayerTowers(tower.ownerId);
        }
        continue;
      }

      // Hostile combat!
      const isSingleUse = Object.keys(force.units).every((u) => Boolean(UNIT_STATS[u as UnitType].range));
      const res = resolveCombat(force.units, tower.units, tower.type);

      if (res.nuked) {
        this.pushEvent({ kind: 'nuke', x: wx, y: wy, playerId: force.ownerId });
      } else if (res.shelled) {
        this.pushEvent({ kind: 'shell', x: wx, y: wy, playerId: force.ownerId });
      }
      if (res.emped) {
        tower.empTicks = EMP_SECONDS * TICKS_PER_SECOND;
        this.pushEvent({ kind: 'emp', x: wx, y: wy, playerId: force.ownerId });
      }

      if (res.defenderLostRuler && tower.ownerId !== null) {
        this.killPlayer(tower.ownerId, force.ownerId, res.defenderLostRuler);
        this.pushEvent({ kind: 'ruler_killed', x: wx, y: wy, playerId: force.ownerId });
      }
      if (res.attackerLostRuler && force.ownerId !== null) {
        this.killPlayer(force.ownerId, tower.ownerId, res.attackerLostRuler);
        this.pushEvent({ kind: 'ruler_killed', x: wx, y: wy, playerId: tower.ownerId });
      }

      if (res.winner === 'attacker' && !isSingleUse) {
        // Captured!
        const prevOwner = tower.ownerId;
        const newOwner = force.ownerId;
        this.setTowerOwner(tower, newOwner);
        tower.units = cloneUnits(force.units);
        if (newOwner !== null) {
          this.recountPlayerTowers(newOwner);
          const p = this.players.get(newOwner);
          if (p) p.score += 10;
          if (this.onWarScore) this.onWarScore(newOwner, prevOwner, 10);
        }
        this.pushEvent({ kind: 'capture', x: wx, y: wy, playerId: newOwner });
        this.onImportantChange?.();

        // Continue marching if path remains and player alive
        const remainingPath = force.path.slice(1);
        if (remainingPath.length >= 2 && force.fuel > 0 && newOwner !== null) {
          const moving = this.extractDispatchUnits(tower);
          if (totalUnits(moving) > 0) {
            this.forces.set(force.id, {
              id: force.id,
              ownerId: newOwner,
              path: remainingPath,
              progress: 0,
              required: progressRequired(remainingPath[0], remainingPath[1]),
              units: moving,
              fuel: force.fuel - 1,
            });
          }
        }
      }
    }

    // No AI bots in human-only mode
    void this.updateBots;
  }

  private updateBots(): void {
    for (const bot of this.players.values()) {
      if (!bot.isBot) continue;
      if (!bot.alive) {
        if (Math.random() < 0.08) {
          this.spawnPlayer(bot.id, bot.alias);
        }
        continue;
      }

      bot.quitTicks--;
      if (bot.quitTicks <= 0) {
        this.killPlayer(bot.id, null, 'Soldier', true);
        bot.quitTicks = 1800 + Math.floor(Math.random() * 2400);
        continue;
      }

      if (bot.warTicks > 0) {
        bot.warTicks--;
        if (bot.warTicks === 0) bot.warTargetId = null;
      }

      // Act occasionally
      if (Math.random() > 0.35) continue;

      const towerIds = [...bot.towers];
      if (towerIds.length === 0) continue;
      const tid = towerIds[Math.floor(Math.random() * towerIds.length)];
      const tower = this.towers[tid];
      if (!tower || tower.empTicks > 0) continue;

      // 1. Upgrade if shielded enough
      const shields = tower.units.Shield ?? 0;
      const upgrades = towerUpgrades(tower.type).filter(
        (u) =>
          u !== 'Helipad' &&
          shields >= TOWER_SPECS[u].upgradeCostShield &&
          hasPrerequisites(u, bot.towerCounts)
      );
      if (upgrades.length > 0 && Math.random() < 0.45) {
        const pick = upgrades[Math.floor(Math.random() * upgrades.length)];
        this.tryUpgradeTower(bot.id, tid, pick);
        continue;
      }

      // 2. Dispatch mobile units
      const mobilePower = MANY_UNITS.reduce((s, u) => s + (tower.units[u] ?? 0), 0);
      const hasRanged = (tower.units.Nuke ?? 0) > 0 || (tower.units.Shell ?? 0) > 0 || (tower.units.Emp ?? 0) > 0;
      if (mobilePower < 2 && !hasRanged) continue;

      const nbrs = this.neighbors[tid];
      if (nbrs.length === 0) continue;

      if (hasRanged) {
        const range = getTowerRangedDistance(tower.type) ?? 25;
        // Find nearby enemy tower in range
        let bestEnemy: number | null = null;
        for (const other of this.towers) {
          if (other.ownerId === null || this.areAllied(bot.id, other.ownerId)) continue;
          if (towerDistance(tid, other.id) <= range) {
            bestEnemy = other.id;
            break;
          }
        }
        if (bestEnemy !== null) {
          this.dispatchForce(bot.id, [tid, bestEnemy], true);
        }
        continue;
      }

      // Score neighbors: prefer neutral if under ambition, weak enemy if strong
      let target: number | null = null;
      let bestScore = -999;
      for (const nid of nbrs) {
        const nt = this.towers[nid];
        if (nt.ownerId === bot.id) {
          // Reinforce frontline from interior
          const isInterior = this.neighbors[nid].some((x) => this.towers[x].ownerId !== bot.id);
          if (isInterior && mobilePower >= 5 && bestScore < 1) {
            bestScore = 1;
            target = nid;
          }
          continue;
        }
        if (this.areAllied(bot.id, nt.ownerId)) continue;
        const def = totalUnits(nt.units);
        let s = nt.ownerId === null ? 6 - def : 4 - def;
        if (nt.ownerId === bot.warTargetId) s += 8;
        if (towerIds.length < bot.ambition && nt.ownerId === null) s += 5;
        if (s > bestScore) {
          bestScore = s;
          target = nid;
        }
      }

      if (target !== null && bestScore > -1) {
        this.dispatchForce(bot.id, [tid, target], true);
      }
    }
  }

  public getSnapshot(playerId: number): GameSnapshot {
    const me = this.players.get(playerId);
    const players: PlayerSnapshot[] = [];
    for (const p of this.players.values()) {
      players.push({
        id: p.id,
        alias: p.alias,
        nationName: p.nationName,
        score: p.score,
        towerCount: p.towers.size,
        alive: p.alive,
        isBot: false,
        online: p.online,
        allies: [...p.allies],
        outgoingAllies: [...p.outgoingAllies],
      });
    }
    players.sort((a, b) => b.score - a.score);

    const towers: TowerSnapshot[] = [];
    for (const t of this.towers) {
      let genProgress = 0;
      const spec = TOWER_SPECS[t.type];
      for (const [u, secs] of Object.entries(spec.generateSecs) as [UnitType, number][]) {
        if (u === 'Shield' && Object.keys(spec.generateSecs).length > 1) continue;
        const cur = t.units[u] ?? 0;
        const cap = spec.capacity[u] ?? 0;
        if (cur < cap) {
          genProgress = Math.min(1, (t.genCounters[u] ?? 0) / (secs * TICKS_PER_SECOND));
        }
        break;
      }
      towers.push({
        id: t.id,
        type: t.type,
        ownerId: t.ownerId,
        units: cloneUnits(t.units),
        supply: t.supply ? [...t.supply] : null,
        empTicks: t.empTicks,
        genProgress,
      });
    }

    const forces: ForceSnapshot[] = [];
    for (const f of this.forces.values()) {
      forces.push({
        id: f.id,
        ownerId: f.ownerId,
        from: f.path[0],
        to: f.path[1],
        progress: f.progress,
        required: f.required,
        path: [...f.path],
        units: cloneUnits(f.units),
        speed: forceSpeed(f.units),
      });
    }

    const events = this.recentEvents
      .filter((e) => e.tick >= this.tick - 6)
      .map((e) => e.event);

    void ALL_TOWER_TYPES;
    void SPAWNABLE_TOWER_TYPES;

    return {
      tick: this.tick,
      meId: playerId,
      alive: me?.alive ?? false,
      deathReason: me?.deathReason ?? null,
      kingTowerId: me?.kingTowerId ?? null,
      towerCounts: me ? { ...me.towerCounts } : {},
      players,
      towers,
      forces,
      chat: this.chat.slice(-25),
      events,
      playerCount: players.filter((p) => p.alive).length,
    };
  }

  public getPlayerScores(): Map<number, { score: number; towerCount: number }> {
    const map = new Map<number, { score: number; towerCount: number }>();
    for (const p of this.players.values()) {
      map.set(p.id, { score: p.score, towerCount: p.towers.size });
    }
    return map;
  }

  // Catch up passive tower generation & scores while nobody was connected (zero DO alarm cost!)
  public catchUpOffline(elapsedSeconds: number): void {
    const clamped = Math.max(0, Math.min(elapsedSeconds, 6 * 3600)); // cap at 6h per wake
    if (clamped < 2) return;
    const elapsedTicks = Math.floor(clamped * TICKS_PER_SECOND);
    for (const tower of this.towers) {
      if (tower.ownerId === null) continue;
      const owner = this.players.get(tower.ownerId);
      if (!owner || !owner.alive) continue;
      if (tower.empTicks > 0) {
        tower.empTicks = Math.max(0, tower.empTicks - elapsedTicks);
        continue;
      }
      const spec = TOWER_SPECS[tower.type];
      owner.score += Math.floor(clamped * spec.scoreWeight);
      for (const [u, secs] of Object.entries(spec.generateSecs) as [UnitType, number][]) {
        const cap = spec.capacity[u] ?? 0;
        const cur = tower.units[u] ?? 0;
        if (cur >= cap) continue;
        const gained = Math.floor(clamped / secs);
        tower.units[u] = Math.min(cap, cur + gained);
      }
    }
    this.tick += elapsedTicks;
    this.lastTickAt = Date.now();
  }

  public serialize(): SerializedWorld {
    const towers = this.towers
      .filter((t) => t.ownerId !== null || t.type !== towerBaseType(t.id) || t.supply !== null || t.empTicks > 0)
      .map((t) => ({
        id: t.id,
        type: t.type,
        ownerId: t.ownerId,
        units: cloneUnits(t.units),
        supply: t.supply ? [...t.supply] : null,
        empTicks: t.empTicks,
        genCounters: { ...t.genCounters },
      }));

    return {
      tick: this.tick,
      nextPlayerId: this.nextPlayerId,
      nextForceId: this.nextForceId,
      nextChatId: this.nextChatId,
      nextEventId: this.nextEventId,
      lastTickAt: this.lastTickAt,
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        alias: p.alias,
        nationName: p.nationName,
        score: p.score,
        alive: p.alive,
        deathReason: p.deathReason,
        allies: [...p.allies],
        outgoingAllies: [...p.outgoingAllies],
      })),
      towers,
      forces: [...this.forces.values()].map((f) => ({
        ...f,
        path: [...f.path],
        units: cloneUnits(f.units),
      })),
      chat: this.chat.slice(-40),
    };
  }

  public hydrate(data: SerializedWorld): void {
    this.tick = data.tick ?? 0;
    this.nextPlayerId = data.nextPlayerId ?? 1;
    this.nextForceId = data.nextForceId ?? 1;
    this.nextChatId = data.nextChatId ?? 1;
    this.nextEventId = data.nextEventId ?? 1;
    this.lastTickAt = data.lastTickAt ?? Date.now();

    this.players.clear();
    for (const p of data.players ?? []) {
      this.players.set(p.id, {
        id: p.id,
        alias: p.alias,
        nationName: p.nationName || `${p.alias} 공화국`,
        score: p.score ?? 0,
        alive: Boolean(p.alive),
        isBot: false,
        online: false,
        deathReason: p.deathReason ?? null,
        towers: new Set(),
        towerCounts: {},
        kingTowerId: null,
        allies: new Set(p.allies ?? []),
        outgoingAllies: new Set(p.outgoingAllies ?? []),
        ambition: 0,
        warTargetId: null,
        warTicks: 0,
        quitTicks: 0,
      });
    }

    // Reset towers to deterministic base state before overlaying persisted entries
    for (let id = 0; id < this.towers.length; id++) {
      const target = this.towers[id];
      const h = (id * 2654435761) >>> 0;
      const units: UnitsMap = {};
      if (h % 3 === 0) units.Soldier = 1;
      else if (h % 5 === 0) units.Shield = 1;
      target.type = towerBaseType(id);
      target.ownerId = null;
      target.units = units;
      target.supply = null;
      target.empTicks = 0;
      target.genCounters = {};
    }

    for (const t of data.towers ?? []) {
      const target = this.towers[t.id];
      if (!target) continue;
      target.type = t.type;
      target.ownerId = t.ownerId;
      target.units = cloneUnits(t.units ?? {});
      target.supply = t.supply ? [...t.supply] : null;
      target.empTicks = t.empTicks ?? 0;
      target.genCounters = { ...(t.genCounters ?? {}) };
      if (t.ownerId !== null) {
        this.players.get(t.ownerId)?.towers.add(t.id);
      }
    }

    for (const id of this.players.keys()) {
      this.recountPlayerTowers(id);
    }

    this.forces.clear();
    for (const f of data.forces ?? []) {
      this.forces.set(f.id, { ...f, path: [...f.path], units: cloneUnits(f.units) });
    }

    this.chat = data.chat ?? [];

    const elapsedSec = (Date.now() - this.lastTickAt) / 1000;
    if (elapsedSec > 5) {
      this.catchUpOffline(elapsedSec);
    }
  }
}
