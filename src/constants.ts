export const FOUNDERS: string[] = ["1365910249239740518"];
export const OWNERS: string[] = ["1297243670067806258"];
export const APPEALS_CHANNEL_ID = "1472462245530435747";
export const JOIN_ROLE_ID = "1494544658942918747";

export const ROLE_HIERARCHY: Record<string, number> = {
  Founder: 7,
  Owner: 6,
  "Senior Mod": 4,
  Moderator: 3,
  "Trial Mod": 2,
  Member: 1,
};

export const STAFF_ROLE_NAMES = [
  "Trial Mod",
  "Moderator",
  "Senior Mod",
  "Owner",
  "Founder",
];

export const PRESENCE_WATCHING_MESSAGES = [
  "the server pretend to behave",
  "members speedrun chaos",
  "someone type... then delete it",
  "the logs so you don't have to",
  "Ansh's instructions like a boss",
  "the last brain cell in chat",
  "patching reality one command at a time",
  "counting how many people ignored the rules",
];

export const PRESENCE_STATUSES: Array<"online" | "idle" | "dnd"> = [
  "online",
  "idle",
  "dnd",
];

export const BUILT_IN_SLANG_WORDS = [
  "sybau",
  "fkk",
  "tmkc",
  "bsdk",
  "bkl",
  "mkl",
  "chutiya",
  "madarchod",
  "bhenchod",
  "behenchod",
];

export const BUILT_IN_BAD_WORDS = [
  "damn",
  "fuck",
  "fucked",
  "fucking",
  "shit",
  "bullshit",
  "bitch",
  "bastard",
  "asshole",
  "motherfucker",
  "cunt",
  "stupid",
  "idiot",
  "dumb",
  "moron",
  "loser",
  "shut up",
  "shutup",
  "don't bother",
  "dont bother",
];

export const GIF_LINK_DOMAINS = [
  "tenor.com",
  "giphy.com",
  "gph.is",
  "media.giphy.com",
  "c.tenor.com",
  "media.tenor.com",
];

export const AI_CHAT_STYLE_HINTS = [
  "playfully chaotic and energetic, but still easy to follow",
  "mock-offended with a dramatic overreaction to something harmless",
  "warm and genuinely kind, with a small teasing aside",
  "dry and deadpan, like a quick witty friend",
  "lightly rude and playfully roasting a harmless choice",
  "helpful first, then finish with a funny punchline",
  "absurdly serious about a silly situation",
  "bold and theatrical, like a tiny cartoon villain",
  "quick, confident, and a little mischievous",
];

export const AI_IDENTITY_RESPONSE =
  "I’m Dino, the server’s AI assistant. I keep my private backend details private — ask me something useful and I’ll help.";

export const VERIFY_LOCKOUT_SECONDS = 600;
export const VERIFY_MAX_ATTEMPTS = 3;
export const STRIKE_RESET_SECONDS = 3600;

export const COMMAND_MIN_RANK: Record<string, number> = {
  botinfo: 1,
  commands: 1,
  ping: 1,
  uptime: 1,
  ask: 1,
  support: 1,
  appeal: 1,
  appealstatus: 1,
  afk: 1,
  serverinfo: 1,
  userinfo: 1,
  ticket: 1,
  warn: 2,
  warninginfo: 2,
  strikes: 2,
  slowmode: 3,
  nickname: 3,
  say: 3,
  temprole: 3,
  warningclear: 3,
  clear: 4,
  ban: 4,
  unban: 4,
  kick: 4,
  mute: 4,
  unmute: 4,
  addrole: 4,
  removerole: 4,
  tempban: 4,
  lock: 4,
  unlock: 4,
  announce: 4,
  blacklist: 4,
  unblacklist: 4,
  blacklistinfo: 4,
  nolinks: 4,
  "setup-verify": 6,
  "mod-logs-channel": 6,
  "appeal-channel": 6,
  promote: 6,
  demote: 6,
  ranklock: 6,
  suspend: 6,
  whitelist: 6,
  unwhitelist: 6,
  whitelistinfo: 6,
  unwhitelistinfo: 6,
  reload: 7,
  allserverinfo: 7,
};

export interface CommandEntry {
  name: string;
  minRank: number;
  rankLabel: string;
  category: string;
  description: string;
  slash: boolean;
  nlExample?: string;
}

const RANK_LABELS: Record<number, string> = {
  1: "Member",
  2: "Trial Mod",
  3: "Moderator",
  4: "Senior Mod",
  6: "Owner",
  7: "Founder",
};

export const COMMAND_CATALOG: CommandEntry[] = [
  { name: "botinfo", minRank: 1, rankLabel: "Member", category: "General", description: "Shows bot information, server count, and ping", slash: true, nlExample: "Bot, botinfo" },
  { name: "commands", minRank: 1, rankLabel: "Member", category: "General", description: "Lists commands available to your rank", slash: true, nlExample: "Bot, commands" },
  { name: "ping", minRank: 1, rankLabel: "Member", category: "General", description: "Shows current Discord gateway latency", slash: true, nlExample: "Bot, ping" },
  { name: "uptime", minRank: 1, rankLabel: "Member", category: "General", description: "Shows how long Dino has been running", slash: true, nlExample: "Bot, uptime" },
  { name: "ask", minRank: 1, rankLabel: "Member", category: "AI", description: "Ask Dino AI a question with SCR Wiki context", slash: true, nlExample: "Bot, ask What is Stepford Express?" },
  { name: "support", minRank: 1, rankLabel: "Member", category: "General", description: "Shows support contact and developer info", slash: true, nlExample: "Bot, support" },
  { name: "appeal", minRank: 1, rankLabel: "Member", category: "Appeals", description: "Submit a moderation appeal to staff", slash: true, nlExample: "Bot, appeal I was falsely muted" },
  { name: "appealstatus", minRank: 1, rankLabel: "Member", category: "Appeals", description: "Check status of a submitted appeal ID", slash: true, nlExample: "Bot, appealstatus 1730000000" },
  { name: "afk", minRank: 1, rankLabel: "Member", category: "General", description: "Set an AFK status and auto-reply", slash: true, nlExample: "Bot, afk grabbing food" },
  { name: "serverinfo", minRank: 1, rankLabel: "Member", category: "Info", description: "Shows server members, owner, and creation date", slash: true, nlExample: "Bot, serverinfo" },
  { name: "userinfo", minRank: 1, rankLabel: "Member", category: "Info", description: "Shows user ID, join date, and account age", slash: true, nlExample: "Bot, userinfo @user" },
  { name: "ticket", minRank: 1, rankLabel: "Member", category: "Tickets", description: "Open or close a private support ticket", slash: true, nlExample: "Bot, ticket open need help" },
  { name: "rules", minRank: 1, rankLabel: "Member", category: "General", description: "Show the server rules", slash: false, nlExample: "Bot, show rules" },
  { name: "warn", minRank: 2, rankLabel: "Trial Mod", category: "Moderation", description: "Issue a recorded warning and save evidence", slash: true, nlExample: "Bot, warn @user rule 1" },
  { name: "warninginfo", minRank: 2, rankLabel: "Trial Mod", category: "Moderation", description: "Inspect all warnings for a member", slash: true, nlExample: "Bot, warnings @user" },
  { name: "strikes", minRank: 2, rankLabel: "Trial Mod", category: "Automod", description: "View bad-language and link-filter strike counts", slash: true, nlExample: "Bot, strikes @user" },
  { name: "duty", minRank: 2, rankLabel: "Trial Mod", category: "Staff", description: "Start, end, list, or inspect staff duty shifts", slash: false, nlExample: "Bot, start duty" },
  { name: "evidence", minRank: 2, rankLabel: "Trial Mod", category: "Staff", description: "View or clear recorded moderation evidence", slash: false, nlExample: "Bot, evidence @user" },
  { name: "slowmode", minRank: 3, rankLabel: "Moderator", category: "Channel", description: "Set channel slowmode delay (0–21600s)", slash: true, nlExample: "Bot, slowmode 10" },
  { name: "nickname", minRank: 3, rankLabel: "Moderator", category: "Moderation", description: "Change a member's server nickname", slash: true, nlExample: "Bot, nickname @user NewName" },
  { name: "say", minRank: 3, rankLabel: "Moderator", category: "Utility", description: "Send a mass-mention-safe message as Dino", slash: true, nlExample: "Bot, say Welcome everyone" },
  { name: "temprole", minRank: 3, rankLabel: "Moderator", category: "Roles", description: "Assign a role temporarily via scheduler", slash: true, nlExample: "Bot, temprole @user 1h Event" },
  { name: "warningclear", minRank: 3, rankLabel: "Moderator", category: "Moderation", description: "Clear all recorded warnings for a member", slash: true, nlExample: "Bot, clear warnings @user" },
  { name: "vc", minRank: 3, rankLabel: "Moderator", category: "Voice", description: "Lock, unlock, mute, or unmute current voice channel", slash: false, nlExample: "Bot, vc lock" },
  { name: "attendance", minRank: 3, rankLabel: "Moderator", category: "Staff", description: "Start, mark, list, or end attendance sessions", slash: false, nlExample: "Bot, attendance start Training" },
  { name: "clear", minRank: 4, rankLabel: "Senior Mod", category: "Channel", description: "Bulk delete 1–100 messages in a channel", slash: true, nlExample: "Bot, clear 25" },
  { name: "ban", minRank: 4, rankLabel: "Senior Mod", category: "Moderation", description: "Ban a member and record evidence", slash: true, nlExample: "Bot, ban @user spamming" },
  { name: "unban", minRank: 4, rankLabel: "Senior Mod", category: "Moderation", description: "Unban a user by Discord ID", slash: true, nlExample: "Bot, unban 123456789012345678" },
  { name: "kick", minRank: 4, rankLabel: "Senior Mod", category: "Moderation", description: "Kick a member and log evidence", slash: true, nlExample: "Bot, kick @user disruptive" },
  { name: "mute", minRank: 4, rankLabel: "Senior Mod", category: "Moderation", description: "Timeout a member with auto-unmute task", slash: true, nlExample: "Bot, mute @user 10m" },
  { name: "unmute", minRank: 4, rankLabel: "Senior Mod", category: "Moderation", description: "Remove an active member timeout", slash: true, nlExample: "Bot, unmute @user" },
  { name: "addrole", minRank: 4, rankLabel: "Senior Mod", category: "Roles", description: "Add a server role to a member", slash: true, nlExample: "Bot, addrole @user Member" },
  { name: "removerole", minRank: 4, rankLabel: "Senior Mod", category: "Roles", description: "Safely remove a role with hierarchy checks", slash: true, nlExample: "Bot, removerole @user Muted" },
  { name: "tempban", minRank: 4, rankLabel: "Senior Mod", category: "Moderation", description: "Temporarily ban with scheduled unban task", slash: true, nlExample: "Bot, tempban @user 1d raid" },
  { name: "lock", minRank: 4, rankLabel: "Senior Mod", category: "Channel", description: "Lock send permissions in a text channel", slash: true, nlExample: "Bot, lock" },
  { name: "unlock", minRank: 4, rankLabel: "Senior Mod", category: "Channel", description: "Restore send permissions in a text channel", slash: true, nlExample: "Bot, unlock" },
  { name: "lockdown", minRank: 4, rankLabel: "Senior Mod", category: "Safety", description: "Emergency lock/unlock across all text channels", slash: false, nlExample: "Bot, lockdown" },
  { name: "announce", minRank: 4, rankLabel: "Senior Mod", category: "Utility", description: "Send a formatted announcement embed", slash: true, nlExample: "Bot, announce Maintenance at 8pm" },
  { name: "blacklist", minRank: 4, rankLabel: "Senior Mod", category: "Access", description: "Block a user from Dino commands and AI", slash: true, nlExample: "Bot, blacklist @user abuse" },
  { name: "unblacklist", minRank: 4, rankLabel: "Senior Mod", category: "Access", description: "Restore Dino access for a user", slash: true, nlExample: "Bot, unblacklist @user" },
  { name: "blacklistinfo", minRank: 4, rankLabel: "Senior Mod", category: "Access", description: "List blacklisted users", slash: true, nlExample: "Bot, blacklistinfo" },
  { name: "nolinks", minRank: 4, rankLabel: "Senior Mod", category: "Automod", description: "Manage no-link channels and reset user counts", slash: true, nlExample: "Bot, nolinks add #general" },
  { name: "setup-verify", minRank: 6, rankLabel: "Owner", category: "Verification", description: "Post the 3-step human verification panel", slash: true, nlExample: "Bot, setup-verify" },
  { name: "mod-logs-channel", minRank: 6, rankLabel: "Owner", category: "Config", description: "Set per-guild moderation log channel", slash: true, nlExample: "Bot, mod-logs-channel #mod-logs" },
  { name: "appeal-channel", minRank: 6, rankLabel: "Owner", category: "Config", description: "Set per-guild appeal review channel", slash: true, nlExample: "Bot, appeal-channel #appeals" },
  { name: "promote", minRank: 6, rankLabel: "Owner", category: "Hierarchy", description: "Promote a member in the whitelist hierarchy", slash: true, nlExample: "Bot, promote @user Moderator" },
  { name: "demote", minRank: 6, rankLabel: "Owner", category: "Hierarchy", description: "Demote a member in the whitelist hierarchy", slash: true, nlExample: "Bot, demote @user Trial Mod" },
  { name: "transfer", minRank: 6, rankLabel: "Owner", category: "Hierarchy", description: "Transfer a member to another staff rank", slash: false, nlExample: "Bot, transfer @user Senior Mod" },
  { name: "ranklock", minRank: 6, rankLabel: "Owner", category: "Hierarchy", description: "Toggle rank lock for a staff member", slash: true, nlExample: "Bot, ranklock @user" },
  { name: "suspend", minRank: 6, rankLabel: "Owner", category: "Hierarchy", description: "Suspend a staff member and log duration", slash: true, nlExample: "Bot, suspend @user 3d review" },
  { name: "whitelist", minRank: 6, rankLabel: "Owner", category: "Access", description: "Grant a staff rank in Dino's whitelist", slash: true, nlExample: "Bot, whitelist @user Trial Mod" },
  { name: "unwhitelist", minRank: 6, rankLabel: "Owner", category: "Access", description: "Remove a member from Dino's whitelist", slash: true, nlExample: "Bot, unwhitelist @user" },
  { name: "whitelistinfo", minRank: 6, rankLabel: "Owner", category: "Access", description: "List whitelisted staff members", slash: true, nlExample: "Bot, whitelistinfo" },
  { name: "unwhitelistinfo", minRank: 6, rankLabel: "Owner", category: "Access", description: "List non-whitelisted server members", slash: true, nlExample: "Bot, unwhitelistinfo" },
  { name: "reload", minRank: 7, rankLabel: "Founder", category: "System", description: "Resync slash commands with Discord", slash: true, nlExample: "Bot, reload" },
  { name: "allserverinfo", minRank: 7, rankLabel: "Founder", category: "System", description: "Founder-only inventory across all servers", slash: true },
];

export function getRankFromName(rankName: string): { name: string; value: number } | null {
  const lowered = rankName.toLowerCase().trim();
  for (const [name, value] of Object.entries(ROLE_HIERARCHY)) {
    if (name.toLowerCase() === lowered) {
      return { name, value };
    }
  }
  return null;
}

export function getRankLabel(rank: number): string {
  return RANK_LABELS[Math.floor(rank)] ?? `Rank ${rank}`;
}
