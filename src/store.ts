import fs from "fs";
import path from "path";
import { STRIKE_RESET_SECONDS } from "./constants.js";

export interface WarningEntry {
  reason: string;
  date: string;
  by: string;
}

export interface BlacklistEntry {
  id: string;
  tag: string;
  reason: string;
  date: string;
  by?: string;
  automatic?: boolean;
}

export interface WhitelistEntry {
  id: string;
  rank: number;
  roleName: string;
  tag?: string;
}

export interface AutomodConfig {
  enabled: boolean;
  badWords: string[];
  antispam: boolean;
  caps: boolean;
  links: boolean;
  max_mentions: number;
}

export interface AppealEntry {
  appeal_id: number;
  guild_id: string;
  user_id: string;
  username: string;
  explanation: string;
  date: string;
  status: "pending" | "accepted" | "denied";
  reviewed_at?: string;
}

export interface AuditLogEntry {
  timestamp: string;
  guild: string;
  guild_id: string;
  user: string;
  user_id: string;
  command: string;
  args: string;
  result: "success" | "failed";
  error?: string | null;
  channel?: string | null;
}

export interface EvidenceEntry {
  id: number;
  guild_id: string;
  user_id: string;
  user_tag: string;
  action: string;
  reason: string;
  moderator_id: string;
  moderator_tag: string;
  timestamp: string;
  duration?: string | null;
}

export interface DutyState {
  active: Record<string, { name: string; display: string; start: string }>;
  history: Array<{
    user_id: string;
    name: string;
    start: string;
    end: string;
    minutes: number;
  }>;
}

export interface ScheduledTask {
  type: "unmute" | "unban" | "remove_role";
  user_id: string;
  guild_id: string;
  role_id?: string;
  run_at: number;
}

export interface ServerActivityEntry {
  last_activity_at?: string;
  last_activity?: string;
  last_activity_channel?: string | null;
  last_message_activity_at?: string;
  last_message_activity?: string;
  last_message_channel?: string | null;
  last_command_at?: string;
  last_command?: string;
  last_moderation_at?: string;
  last_moderation_action?: string;
  daily_counts?: Record<string, number>;
}

export interface GuildBotSettings {
  mod_logs_channel_id?: string | null;
  appeal_channel_id?: string | null;
  welcome_enabled?: boolean;
  welcome_channel_id?: string | null;
  welcome_message?: string | null;
}

export interface LinkViolationEntry {
  count: number;
  history: string[];
}

export interface BadwordStrikeEntry {
  count: number;
  last_ts: number;
}

export interface DinoStoreData {
  warns: Record<string, WarningEntry[]>;
  blacklist: BlacklistEntry[];
  whitelist: WhitelistEntry[];
  automod: AutomodConfig;
  ranklocks: Record<string, boolean>;
  promotions: Array<Record<string, unknown>>;
  demotions: Array<Record<string, unknown>>;
  suspensions: Array<Record<string, unknown>>;
  appeals: AppealEntry[];
  tickets: Record<string, unknown>;
  audit_logs: AuditLogEntry[];
  server_activity: Record<string, ServerActivityEntry>;
  scheduled_tasks: ScheduledTask[];
  bot_config: { guilds: Record<string, GuildBotSettings> };
  duty: DutyState;
  evidence: EvidenceEntry[];
  link_channels: Record<string, string[]>;
  link_violations: Record<string, Record<string, LinkViolationEntry>>;
  badword_strikes: Record<string, BadwordStrikeEntry>;
}

const MAX_AUDIT_LOGS = 500;
const MAX_EVIDENCE = 500;
const MAX_APPEALS = 500;
const MAX_DUTY_HISTORY = 200;
const MAX_RANK_HISTORY = 200;
const MAX_LINK_HISTORY = 20;
const FLUSH_DEBOUNCE_MS = 1500;

const DEFAULT_STORE: DinoStoreData = {
  warns: {},
  blacklist: [],
  whitelist: [],
  automod: {
    enabled: false,
    badWords: ["badword1", "badword2"],
    antispam: false,
    caps: false,
    links: false,
    max_mentions: 5,
  },
  ranklocks: {},
  promotions: [],
  demotions: [],
  suspensions: [],
  appeals: [],
  tickets: {},
  audit_logs: [],
  server_activity: {},
  scheduled_tasks: [],
  bot_config: { guilds: {} },
  duty: { active: {}, history: [] },
  evidence: [],
  link_channels: {},
  link_violations: {},
  badword_strikes: {},
};

let resolvedDataDir = path.resolve(process.env.DATA_DIR?.trim() || "./data");
let storePath = path.resolve(resolvedDataDir, "dino_store.json");

let state: DinoStoreData = structuredClone(DEFAULT_STORE);
let initialized = false;
let dirty = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

export function getDataDir(): string {
  return resolvedDataDir;
}

function readLegacyFile<T>(filename: string): T | null {
  const roots = [resolvedDataDir, process.cwd()];
  for (const base of roots) {
    try {
      const filePath = path.resolve(base, filename);
      if (!filePath.startsWith(path.resolve(base) + path.sep)) continue;
      if (!fs.existsSync(filePath)) continue;
      return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
    } catch {
      continue;
    }
  }
  return null;
}

function pruneExpiredState(): void {
  const nowSec = Date.now() / 1000;
  for (const [key, entry] of Object.entries(state.badword_strikes)) {
    if (!entry || nowSec - entry.last_ts >= STRIKE_RESET_SECONDS) {
      delete state.badword_strikes[key];
    }
  }
  if (state.audit_logs.length > MAX_AUDIT_LOGS) {
    state.audit_logs = state.audit_logs.slice(-MAX_AUDIT_LOGS);
  }
  if (state.evidence.length > MAX_EVIDENCE) {
    state.evidence = state.evidence.slice(-MAX_EVIDENCE);
  }
  if (state.appeals.length > MAX_APPEALS) {
    state.appeals = state.appeals.slice(-MAX_APPEALS);
  }
  if (state.duty.history.length > MAX_DUTY_HISTORY) {
    state.duty.history = state.duty.history.slice(-MAX_DUTY_HISTORY);
  }
  if (state.promotions.length > MAX_RANK_HISTORY) {
    state.promotions = state.promotions.slice(-MAX_RANK_HISTORY);
  }
  if (state.demotions.length > MAX_RANK_HISTORY) {
    state.demotions = state.demotions.slice(-MAX_RANK_HISTORY);
  }
  if (state.suspensions.length > MAX_RANK_HISTORY) {
    state.suspensions = state.suspensions.slice(-MAX_RANK_HISTORY);
  }
}

export function initStore(): DinoStoreData {
  if (initialized) return state;

  resolvedDataDir = path.resolve(process.env.DATA_DIR?.trim() || "./data");
  storePath = path.resolve(resolvedDataDir, "dino_store.json");

  if (!fs.existsSync(resolvedDataDir)) {
    fs.mkdirSync(resolvedDataDir, { recursive: true });
  }

  if (fs.existsSync(storePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf-8")) as Partial<DinoStoreData>;
      state = {
        ...structuredClone(DEFAULT_STORE),
        ...parsed,
        automod: {
          ...DEFAULT_STORE.automod,
          ...(parsed.automod ?? {}),
          badWords: Array.isArray(parsed.automod?.badWords)
            ? parsed.automod.badWords
            : DEFAULT_STORE.automod.badWords,
        },
        bot_config: {
          guilds: parsed.bot_config?.guilds ?? {},
        },
        duty: {
          active: parsed.duty?.active ?? {},
          history: Array.isArray(parsed.duty?.history) ? parsed.duty.history : [],
        },
      };
      pruneExpiredState();
    } catch {
      state = structuredClone(DEFAULT_STORE);
    }
  } else {
    state = structuredClone(DEFAULT_STORE);
    const legacyWarns = readLegacyFile<DinoStoreData["warns"]>("warns.json");
    if (legacyWarns && typeof legacyWarns === "object") state.warns = legacyWarns;
    const legacyBlacklist = readLegacyFile<DinoStoreData["blacklist"]>("blacklist.json");
    if (Array.isArray(legacyBlacklist)) state.blacklist = legacyBlacklist;
    const legacyWhitelist = readLegacyFile<DinoStoreData["whitelist"]>("whitelist.json");
    if (Array.isArray(legacyWhitelist)) state.whitelist = legacyWhitelist;
    const legacyAutomod = readLegacyFile<Partial<AutomodConfig>>("automod.json");
    if (legacyAutomod && typeof legacyAutomod === "object") {
      state.automod = { ...DEFAULT_STORE.automod, ...legacyAutomod };
    }
    const legacyAppeals = readLegacyFile<DinoStoreData["appeals"]>("appeals.json");
    if (Array.isArray(legacyAppeals)) state.appeals = legacyAppeals;
    const legacyEvidence = readLegacyFile<DinoStoreData["evidence"]>("evidence.json");
    if (Array.isArray(legacyEvidence)) state.evidence = legacyEvidence;
    const legacyDuty = readLegacyFile<DinoStoreData["duty"]>("duty.json");
    if (legacyDuty && typeof legacyDuty === "object") state.duty = legacyDuty;
    const legacyLinkChannels = readLegacyFile<DinoStoreData["link_channels"]>("link_channels.json");
    if (legacyLinkChannels && typeof legacyLinkChannels === "object") {
      state.link_channels = legacyLinkChannels;
    }
    const legacyLinkViolations = readLegacyFile<DinoStoreData["link_violations"]>("link_violations.json");
    if (legacyLinkViolations && typeof legacyLinkViolations === "object") {
      state.link_violations = legacyLinkViolations;
    }
    const legacyRanklocks = readLegacyFile<DinoStoreData["ranklocks"]>("ranklocks.json");
    if (legacyRanklocks && typeof legacyRanklocks === "object") {
      state.ranklocks = legacyRanklocks;
    }
    pruneExpiredState();
    dirty = true;
    flushStore();
  }

  initialized = true;
  return state;
}

export function getStore(): DinoStoreData {
  if (!initialized) initStore();
  return state;
}

export function flushStore(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!dirty && fs.existsSync(storePath)) return;
  try {
    pruneExpiredState();
    if (!fs.existsSync(resolvedDataDir)) {
      fs.mkdirSync(resolvedDataDir, { recursive: true });
    }
    const tmpPath = `${storePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state), "utf-8");
    fs.renameSync(tmpPath, storePath);
    dirty = false;
  } catch (err) {
    console.error("[Store] Failed to write store:", err instanceof Error ? err.message : err);
  }
}

export function persistStore(): void {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushStore();
  }, FLUSH_DEBOUNCE_MS);
  flushTimer.unref();
}

export function getGuildSettings(guildId: string): GuildBotSettings {
  return getStore().bot_config.guilds[guildId] ?? {};
}

export function setGuildSettings(guildId: string, changes: Partial<GuildBotSettings>): GuildBotSettings {
  const s = getStore();
  const next = { ...(s.bot_config.guilds[guildId] ?? {}), ...changes };
  s.bot_config.guilds[guildId] = next;
  persistStore();
  return next;
}

export function isBlacklisted(userId: string): boolean {
  return getStore().blacklist.some((entry) => String(entry.id) === String(userId));
}

export function addBlacklist(entry: BlacklistEntry): boolean {
  const s = getStore();
  if (isBlacklisted(entry.id)) return false;
  s.blacklist.push(entry);
  persistStore();
  return true;
}

export function removeBlacklist(userId: string): boolean {
  const s = getStore();
  const before = s.blacklist.length;
  s.blacklist = s.blacklist.filter((entry) => String(entry.id) !== String(userId));
  if (s.blacklist.length === before) return false;
  persistStore();
  return true;
}

export function setWhitelist(entry: WhitelistEntry): void {
  const s = getStore();
  s.whitelist = s.whitelist.filter((w) => String(w.id) !== String(entry.id));
  s.whitelist.push(entry);
  persistStore();
}

export function removeWhitelist(userId: string): boolean {
  const s = getStore();
  const before = s.whitelist.length;
  s.whitelist = s.whitelist.filter((w) => String(w.id) !== String(userId));
  if (s.whitelist.length === before) return false;
  persistStore();
  return true;
}

export function addWarning(userId: string, reason: string, by: string): number {
  const s = getStore();
  if (!s.warns[userId]) s.warns[userId] = [];
  s.warns[userId].push({ reason, date: new Date().toISOString(), by });
  persistStore();
  return s.warns[userId].length;
}

export function clearWarnings(userId: string): void {
  const s = getStore();
  delete s.warns[userId];
  persistStore();
}

export function saveEvidence(entry: Omit<EvidenceEntry, "id" | "timestamp">): EvidenceEntry {
  const s = getStore();
  const full: EvidenceEntry = {
    ...entry,
    id: Date.now(),
    timestamp: new Date().toISOString(),
  };
  s.evidence.push(full);
  if (s.evidence.length > MAX_EVIDENCE) {
    s.evidence = s.evidence.slice(-MAX_EVIDENCE);
  }
  persistStore();
  return full;
}

export function clearEvidenceForUser(guildId: string, userId: string): number {
  const s = getStore();
  const before = s.evidence.length;
  s.evidence = s.evidence.filter((e) => !(e.guild_id === guildId && e.user_id === userId));
  const removed = before - s.evidence.length;
  if (removed > 0) persistStore();
  return removed;
}

export function addAuditLog(entry: Omit<AuditLogEntry, "timestamp">): void {
  const s = getStore();
  s.audit_logs.push({ ...entry, timestamp: new Date().toISOString() });
  if (s.audit_logs.length > MAX_AUDIT_LOGS) {
    s.audit_logs = s.audit_logs.slice(-MAX_AUDIT_LOGS);
  }
  persistStore();
}

export function recordServerActivity(
  guildId: string,
  kind: "message" | "command" | "command_message" | "moderation" | "action",
  label: string,
  channelName?: string | null,
  commandName?: string | null
): void {
  const s = getStore();
  if (!s.server_activity[guildId]) s.server_activity[guildId] = {};
  const rec = s.server_activity[guildId];
  const nowIso = new Date().toISOString();
  const cleanLabel = label.replace(/\s+/g, " ").trim().slice(0, 120);
  const cleanChannel = channelName ? channelName.replace(/\s+/g, " ").trim().slice(0, 90) : null;

  rec.last_activity_at = nowIso;
  rec.last_activity = cleanLabel;
  rec.last_activity_channel = cleanChannel;

  if (kind === "message" || kind === "command_message") {
    rec.last_message_activity_at = nowIso;
    rec.last_message_activity = cleanLabel;
    rec.last_message_channel = cleanChannel;
  }
  if (kind === "command" || kind === "command_message") {
    rec.last_command_at = nowIso;
    rec.last_command = (commandName || cleanLabel).slice(0, 100);
  }
  if (kind === "moderation") {
    rec.last_moderation_at = nowIso;
    rec.last_moderation_action = cleanLabel;
  }

  const today = nowIso.slice(0, 10);
  if (!rec.daily_counts) rec.daily_counts = {};
  rec.daily_counts[today] = (rec.daily_counts[today] ?? 0) + 1;
  const days = Object.keys(rec.daily_counts).sort();
  while (days.length > 7) {
    const oldest = days.shift();
    if (oldest) delete rec.daily_counts[oldest];
  }
  persistStore();
}

export function recordBadwordStrike(scopeKey: string, userId: string): number {
  const s = getStore();
  const key = `${scopeKey}:${userId}`;
  const now = Date.now() / 1000;
  const prev = s.badword_strikes[key];
  const count = prev && now - prev.last_ts < STRIKE_RESET_SECONDS ? prev.count + 1 : 1;
  s.badword_strikes[key] = { count, last_ts: now };
  persistStore();
  return count;
}

export function getBadwordStrikes(scopeKey: string, userId: string): number {
  const s = getStore();
  const key = `${scopeKey}:${userId}`;
  const now = Date.now() / 1000;
  const prev = s.badword_strikes[key];
  return prev && now - prev.last_ts < STRIKE_RESET_SECONDS ? prev.count : 0;
}

export function resetBadwordStrikes(scopeKey: string, userId: string): void {
  const s = getStore();
  delete s.badword_strikes[`${scopeKey}:${userId}`];
  persistStore();
}

export function recordLinkViolation(guildId: string, userId: string): number {
  const s = getStore();
  if (!s.link_violations[guildId]) s.link_violations[guildId] = {};
  const existing = s.link_violations[guildId][userId] ?? { count: 0, history: [] };
  existing.count += 1;
  existing.history.push(new Date().toISOString());
  if (existing.history.length > MAX_LINK_HISTORY) {
    existing.history = existing.history.slice(-MAX_LINK_HISTORY);
  }
  s.link_violations[guildId][userId] = existing;
  persistStore();
  return existing.count;
}

export function getLinkViolations(guildId: string, userId: string): number {
  return getStore().link_violations[guildId]?.[userId]?.count ?? 0;
}

export function resetLinkViolations(guildId: string, userId: string): boolean {
  const s = getStore();
  if (s.link_violations[guildId]?.[userId]) {
    delete s.link_violations[guildId][userId];
    persistStore();
    return true;
  }
  return false;
}

export function resetAllLinkViolationsForUser(userId: string): number {
  const s = getStore();
  let removed = 0;
  for (const guildId of Object.keys(s.link_violations)) {
    if (s.link_violations[guildId]?.[userId]) {
      delete s.link_violations[guildId][userId];
      removed++;
    }
  }
  if (removed > 0) persistStore();
  return removed;
}
