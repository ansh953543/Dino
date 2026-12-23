import {
  ActionRowBuilder,
  ActivityType,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  Colors,
  EmbedBuilder,
  GatewayIntentBits,
  Guild,
  GuildMember,
  Message,
  ModalBuilder,
  Options,
  Partials,
  PermissionFlagsBits,
  PresenceStatusData,
  REST,
  Routes,
  SlashCommandBuilder,
  TextChannel,
  TextInputBuilder,
  TextInputStyle,
  User,
  VoiceChannel,
} from "discord.js";
import { askDino, checkProfanityAI, interpretNLCommand, sweepAiCaches } from "./ai.js";
import {
  COMMAND_CATALOG,
  FOUNDERS,
  JOIN_ROLE_ID,
  OWNERS,
  PRESENCE_STATUSES,
  PRESENCE_WATCHING_MESSAGES,
  ROLE_HIERARCHY,
  VERIFY_LOCKOUT_SECONDS,
  VERIFY_MAX_ATTEMPTS,
  getRankFromName,
  getRankLabel,
} from "./constants.js";
import {
  containsDinoFamilyInsult,
  containsNonGifLink,
  createVerifyChallenge,
  findBadLanguageMatches,
  isDmRequest,
  isInternalAiRequest,
  isNonviolentContactStatement,
  neutralizeMassMentions,
  normalizeForFilter,
  parseDuration,
  splitForDiscord,
  stripDiscordMentions,
} from "./filters.js";
import {
  addAuditLog,
  addBlacklist,
  addWarning,
  clearEvidenceForUser,
  clearWarnings,
  flushStore,
  getBadwordStrikes,
  getGuildSettings,
  getLinkViolations,
  getStore,
  isBlacklisted,
  persistStore,
  recordBadwordStrike,
  recordLinkViolation,
  recordServerActivity,
  removeBlacklist,
  removeWhitelist,
  resetBadwordStrikes,
  resetLinkViolations,
  saveEvidence,
  setGuildSettings,
  setWhitelist,
} from "./store.js";

const startedAt = Date.now();
let botClient: Client | null = null;
let syncedCommandsCount = 0;

let statusTimeout: ReturnType<typeof setTimeout> | null = null;
let activityInterval: ReturnType<typeof setInterval> | null = null;
let timersInterval: ReturnType<typeof setInterval> | null = null;
let sweepInterval: ReturnType<typeof setInterval> | null = null;

let currentPresenceStatus: PresenceStatusData = "dnd";
let currentActivityName =
  PRESENCE_WATCHING_MESSAGES[Math.floor(Math.random() * PRESENCE_WATCHING_MESSAGES.length)];

const afkMap = new Map<string, { reason: string; timestamp: number }>();
const recentJoinsMap = new Map<string, number[]>();
const attendanceMap = new Map<
  string,
  { name: string; startedBy: string; start: string; present: string[] }
>();
const verifyAttempts = new Map<string, { count: number; lockedUntil: number }>();
const pendingChallenges = new Map<
  string,
  { code: string; mathA: string; puzzleA: string; expiresAt: number }
>();

const MAX_PENDING_CHALLENGES = 200;
const MAX_VERIFY_ATTEMPTS = 500;
const MAX_AFK_ENTRIES = 500;

export function formatUptime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  return `${hours}h ${minutes}m ${seconds}s`;
}

function getMemberRank(member: GuildMember | User): number {
  if (FOUNDERS.includes(member.id)) return 7;
  if (OWNERS.includes(member.id)) return 6.5;
  const entry = getStore().whitelist.find((w) => String(w.id) === member.id);
  return entry ? entry.rank : 1;
}

function isAuthorized(
  member: GuildMember,
  requiredRank: number,
  perm?: bigint
): boolean {
  if (getMemberRank(member) >= requiredRank) return true;
  if (perm && member.permissions.has(perm)) return true;
  return false;
}

function checkHierarchy(executor: GuildMember, target: GuildMember | User | null): boolean {
  if (!target) return true;
  const eRank = getMemberRank(executor);
  const tRank = getMemberRank(target);
  if (botClient?.user && target.id === botClient.user.id) {
    return FOUNDERS.includes(executor.id) || OWNERS.includes(executor.id);
  }
  if (tRank === 7) return false;
  if (tRank === 6.5) return eRank > 6.5;
  if (eRank === 7) return target.id !== executor.id;
  return eRank > tRank && target.id !== executor.id;
}

function buildCommandsEmbed(rank: number): EmbedBuilder {
  const available = COMMAND_CATALOG.filter((c) => rank >= c.minRank);
  const grouped = new Map<string, string[]>();
  for (const cmd of available) {
    const label = cmd.slash ? `\`/${cmd.name}\`` : `\`Bot, ${cmd.name}\``;
    const list = grouped.get(cmd.category) ?? [];
    list.push(label);
    grouped.set(cmd.category, list);
  }

  const embed = new EmbedBuilder()
    .setTitle("Commands You Can Use")
    .setColor(Colors.Blurple)
    .setDescription(
      `Your rank: **${getRankLabel(rank)}** (${available.length} commands)\nPrefix slash commands with \`/\` or talk naturally with \`Bot, <command>\`.`
    );

  for (const [category, items] of grouped) {
    embed.addFields({
      name: category,
      value: items.join(" · ").slice(0, 1024),
      inline: false,
    });
  }
  return embed;
}

async function openTicketChannel(
  guild: Guild,
  user: User,
  reason: string
): Promise<{ created: boolean; channel?: TextChannel; message: string }> {
  const safeName = user.username.toLowerCase().replace(/[^a-z0-9-]/g, "") || user.id;
  const name = `ticket-${safeName}`.slice(0, 90);
  const existing = guild.channels.cache.find((c) => c.name === name);
  if (existing && existing.isTextBased()) {
    return { created: false, channel: existing as TextChannel, message: `Ticket already open: ${existing}` };
  }
  const ch = await guild.channels.create({
    name,
    type: ChannelType.GuildText,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: user.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages],
      },
    ],
  });
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("ticket_claim").setLabel("Claim").setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`ticket_close:${user.id}`)
      .setLabel("Close")
      .setStyle(ButtonStyle.Danger)
  );
  await ch.send({
    embeds: [
      new EmbedBuilder()
        .setTitle("Support Ticket")
        .setColor(Colors.Blue)
        .addFields(
          { name: "User", value: `${user}`, inline: true },
          { name: "Reason", value: reason.slice(0, 500), inline: true }
        ),
    ],
    components: [row],
  });
  return { created: true, channel: ch, message: `Ticket created: ${ch}` };
}

async function logAction(
  guild: Guild | null,
  executorName: string,
  action: string,
  detail?: string,
  color: number = Colors.Red
): Promise<void> {
  if (!guild) return;
  const isMod =
    /(warn|ban|unban|kick|mute|timeout|slowmode|nickname|role|rank|suspend|blacklist|whitelist|link filter|automod|lock|unlock|clear|strike|appeal|vc |lockdown|verification)/i.test(
      action
    );
  recordServerActivity(guild.id, isMod ? "moderation" : "action", action);

  const chId = getGuildSettings(guild.id).mod_logs_channel_id;
  if (!chId) return;
  const ch = guild.channels.cache.get(chId);
  if (!ch || !ch.isTextBased()) return;

  try {
    const embed = new EmbedBuilder()
      .setTitle("Mod Log")
      .setColor(color)
      .setTimestamp()
      .addFields(
        { name: "Executor", value: String(executorName).slice(0, 256), inline: true },
        { name: "Action", value: String(action).slice(0, 256), inline: true }
      )
      .setFooter({ text: `Guild: ${guild.name}` });
    if (detail) {
      embed.addFields({ name: "Details", value: detail.slice(0, 1024), inline: false });
    }
    await (ch as TextChannel).send({ embeds: [embed] });
  } catch (err) {
    const code = (err as { code?: number })?.code;
    if (code === 10003 || code === 50013) {
      setGuildSettings(guild.id, { mod_logs_channel_id: null });
    }
  }
}

async function applyPresence(): Promise<void> {
  if (!botClient?.user) return;
  try {
    botClient.user.setPresence({
      status: currentPresenceStatus,
      activities: [{ name: currentActivityName, type: ActivityType.Watching }],
    });
  } catch {
    // Non-fatal
  }
}

function schedulePresenceRotation(): void {
  const rotateStatus = () => {
    const delayMs = (3 + Math.random() * 12) * 60_000;
    statusTimeout = setTimeout(() => {
      currentPresenceStatus =
        PRESENCE_STATUSES[Math.floor(Math.random() * PRESENCE_STATUSES.length)];
      void applyPresence();
      rotateStatus();
    }, delayMs);
    statusTimeout.unref();
  };
  rotateStatus();

  activityInterval = setInterval(() => {
    const choices = PRESENCE_WATCHING_MESSAGES.filter((m) => m !== currentActivityName);
    currentActivityName = choices[Math.floor(Math.random() * choices.length)];
    void applyPresence();
  }, 5 * 60_000);
  activityInterval.unref();
}

function scheduleTimersLoop(): void {
  timersInterval = setInterval(async () => {
    if (!botClient?.isReady()) return;
    const store = getStore();
    const now = Date.now() / 1000;
    const remaining = [];
    let changed = false;

    for (const task of store.scheduled_tasks) {
      if (task.run_at && task.run_at <= now) {
        changed = true;
        const guild = botClient.guilds.cache.get(task.guild_id);
        if (!guild) continue;
        try {
          if (task.type === "unmute") {
            const member = await guild.members.fetch(task.user_id).catch(() => null);
            if (member) await member.timeout(null, "Scheduled unmute");
          } else if (task.type === "unban") {
            await guild.members.unban(task.user_id, "Scheduled unban").catch(() => null);
          } else if (task.type === "remove_role" && task.role_id) {
            const member = await guild.members.fetch(task.user_id).catch(() => null);
            if (member) await member.roles.remove(task.role_id).catch(() => null);
          }
        } catch {
          // Ignore individual task failures
        }
      } else {
        remaining.push(task);
      }
    }

    if (changed) {
      store.scheduled_tasks = remaining;
      persistStore();
    }
  }, 60_000);
  timersInterval.unref();
}

function scheduleMemorySweeper(): void {
  sweepInterval = setInterval(() => {
    const nowMs = Date.now();
    const nowSec = nowMs / 1000;

    for (const [id, ch] of pendingChallenges) {
      if (nowMs > ch.expiresAt) pendingChallenges.delete(id);
    }
    while (pendingChallenges.size > MAX_PENDING_CHALLENGES) {
      const oldest = pendingChallenges.keys().next().value;
      if (oldest === undefined) break;
      pendingChallenges.delete(oldest);
    }

    for (const [uid, info] of verifyAttempts) {
      if (info.lockedUntil > 0 && nowMs > info.lockedUntil) {
        verifyAttempts.delete(uid);
      }
    }
    while (verifyAttempts.size > MAX_VERIFY_ATTEMPTS) {
      const oldest = verifyAttempts.keys().next().value;
      if (oldest === undefined) break;
      verifyAttempts.delete(oldest);
    }

    for (const [gid, times] of recentJoinsMap) {
      const active = times.filter((t) => nowSec - t < 15);
      if (active.length === 0) recentJoinsMap.delete(gid);
      else recentJoinsMap.set(gid, active);
    }

    while (afkMap.size > MAX_AFK_ENTRIES) {
      const oldest = afkMap.keys().next().value;
      if (oldest === undefined) break;
      afkMap.delete(oldest);
    }

    sweepAiCaches();
  }, 5 * 60_000);
  sweepInterval.unref();
}

function buildSlashCommands() {
  const rankChoices = Object.keys(ROLE_HIERARCHY)
    .filter((k) => k !== "Member")
    .map((name) => ({ name, value: name }));

  return [
    new SlashCommandBuilder().setName("botinfo").setDescription("Shows bot information"),
    new SlashCommandBuilder().setName("commands").setDescription("Shows commands you have access to"),
    new SlashCommandBuilder().setName("ping").setDescription("Shows bot latency"),
    new SlashCommandBuilder().setName("uptime").setDescription("Shows bot uptime"),
    new SlashCommandBuilder()
      .setName("ask")
      .setDescription("Ask Dino AI a question")
      .addStringOption((o) => o.setName("question").setDescription("Your question").setRequired(true)),
    new SlashCommandBuilder().setName("support").setDescription("Get support info"),
    new SlashCommandBuilder()
      .setName("appeal")
      .setDescription("Submit an appeal")
      .addStringOption((o) =>
        o.setName("explanation").setDescription("Your appeal explanation").setRequired(true)
      ),
    new SlashCommandBuilder()
      .setName("appealstatus")
      .setDescription("Check appeal status")
      .addIntegerOption((o) => o.setName("appeal_id").setDescription("Appeal ID").setRequired(true)),
    new SlashCommandBuilder()
      .setName("afk")
      .setDescription("Set AFK status")
      .addStringOption((o) => o.setName("reason").setDescription("Reason for being AFK")),
    new SlashCommandBuilder().setName("serverinfo").setDescription("Shows server information"),
    new SlashCommandBuilder()
      .setName("userinfo")
      .setDescription("Shows user information")
      .addUserOption((o) => o.setName("member").setDescription("User to inspect")),
    new SlashCommandBuilder()
      .setName("ticket")
      .setDescription("Manage support tickets")
      .addStringOption((o) =>
        o
          .setName("action")
          .setDescription("open or close")
          .setRequired(true)
          .addChoices({ name: "open", value: "open" }, { name: "close", value: "close" })
      )
      .addStringOption((o) => o.setName("reason").setDescription("Reason for ticket")),
    new SlashCommandBuilder()
      .setName("warn")
      .setDescription("Warn a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
      .addUserOption((o) => o.setName("member").setDescription("User to warn").setRequired(true))
      .addStringOption((o) => o.setName("reason").setDescription("Reason")),
    new SlashCommandBuilder()
      .setName("warninginfo")
      .setDescription("Show warnings for a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true)),
    new SlashCommandBuilder()
      .setName("warningclear")
      .setDescription("Clear warnings for a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true)),
    new SlashCommandBuilder()
      .setName("strikes")
      .setDescription("View bad-language and link-filter strikes")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true)),
    new SlashCommandBuilder()
      .setName("slowmode")
      .setDescription("Set slowmode for channel")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
      .addIntegerOption((o) =>
        o.setName("seconds").setDescription("Seconds (0-21600)").setRequired(true)
      ),
    new SlashCommandBuilder()
      .setName("nickname")
      .setDescription("Change user nickname")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      .addStringOption((o) => o.setName("new_name").setDescription("New nickname").setRequired(true)),
    new SlashCommandBuilder()
      .setName("say")
      .setDescription("Send a message as Dino")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
      .addStringOption((o) => o.setName("message").setDescription("Message").setRequired(true))
      .addChannelOption((o) =>
        o.setName("channel").setDescription("Target channel").addChannelTypes(ChannelType.GuildText)
      ),
    new SlashCommandBuilder()
      .setName("clear")
      .setDescription("Clear messages (1-100)")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
      .addIntegerOption((o) =>
        o.setName("amount").setDescription("Amount (1-100)").setRequired(true)
      ),
    new SlashCommandBuilder()
      .setName("ban")
      .setDescription("Ban a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
      .addUserOption((o) => o.setName("member").setDescription("User to ban").setRequired(true))
      .addStringOption((o) => o.setName("reason").setDescription("Reason")),
    new SlashCommandBuilder()
      .setName("tempban")
      .setDescription("Temporarily ban a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      .addStringOption((o) => o.setName("duration").setDescription("e.g. 1d, 6h").setRequired(true))
      .addStringOption((o) => o.setName("reason").setDescription("Reason")),
    new SlashCommandBuilder()
      .setName("unban")
      .setDescription("Unban a user by ID")
      .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
      .addStringOption((o) => o.setName("user_id").setDescription("Discord user ID").setRequired(true)),
    new SlashCommandBuilder()
      .setName("kick")
      .setDescription("Kick a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      .addStringOption((o) => o.setName("reason").setDescription("Reason")),
    new SlashCommandBuilder()
      .setName("mute")
      .setDescription("Timeout a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      .addStringOption((o) => o.setName("duration").setDescription("e.g. 10m, 1h")),
    new SlashCommandBuilder()
      .setName("unmute")
      .setDescription("Remove timeout from a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true)),
    new SlashCommandBuilder()
      .setName("lock")
      .setDescription("Lock a text channel")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
      .addChannelOption((o) =>
        o.setName("channel").setDescription("Channel").addChannelTypes(ChannelType.GuildText)
      ),
    new SlashCommandBuilder()
      .setName("unlock")
      .setDescription("Unlock a text channel")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
      .addChannelOption((o) =>
        o.setName("channel").setDescription("Channel").addChannelTypes(ChannelType.GuildText)
      ),
    new SlashCommandBuilder()
      .setName("announce")
      .setDescription("Send an announcement")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
      .addStringOption((o) => o.setName("message").setDescription("Message").setRequired(true)),
    new SlashCommandBuilder()
      .setName("addrole")
      .setDescription("Add a role to a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      .addStringOption((o) => o.setName("role_name").setDescription("Role name").setRequired(true)),
    new SlashCommandBuilder()
      .setName("removerole")
      .setDescription("Remove a role from a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      .addStringOption((o) => o.setName("role_name").setDescription("Role name").setRequired(true)),
    new SlashCommandBuilder()
      .setName("temprole")
      .setDescription("Assign a temporary role")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      .addStringOption((o) => o.setName("duration").setDescription("e.g. 1h").setRequired(true))
      .addStringOption((o) => o.setName("role_name").setDescription("Role name").setRequired(true)),
    new SlashCommandBuilder()
      .setName("blacklist")
      .setDescription("Blacklist a user from Dino")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      .addStringOption((o) => o.setName("reason").setDescription("Reason")),
    new SlashCommandBuilder()
      .setName("unblacklist")
      .setDescription("Remove a user from blacklist")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true)),
    new SlashCommandBuilder()
      .setName("blacklistinfo")
      .setDescription("Show blacklisted users")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),
    new SlashCommandBuilder()
      .setName("whitelist")
      .setDescription("Whitelist a user with a rank")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      .addStringOption((o) =>
        o
          .setName("rank_name")
          .setDescription("Rank name")
          .setRequired(true)
          .addChoices(...rankChoices)
      ),
    new SlashCommandBuilder()
      .setName("unwhitelist")
      .setDescription("Remove a user from whitelist")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true)),
    new SlashCommandBuilder()
      .setName("whitelistinfo")
      .setDescription("Show whitelisted users")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
    new SlashCommandBuilder()
      .setName("unwhitelistinfo")
      .setDescription("Show non-whitelisted server members")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
    new SlashCommandBuilder()
      .setName("promote")
      .setDescription("Promote a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      .addStringOption((o) =>
        o
          .setName("rank_name")
          .setDescription("New rank")
          .setRequired(true)
          .addChoices(...rankChoices)
      )
      .addStringOption((o) => o.setName("reason").setDescription("Reason")),
    new SlashCommandBuilder()
      .setName("demote")
      .setDescription("Demote a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      .addStringOption((o) =>
        o
          .setName("rank_name")
          .setDescription("New rank")
          .setRequired(true)
          .addChoices(...rankChoices)
      )
      .addStringOption((o) => o.setName("reason").setDescription("Reason")),
    new SlashCommandBuilder()
      .setName("ranklock")
      .setDescription("Toggle rank lock for a user")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true)),
    new SlashCommandBuilder()
      .setName("suspend")
      .setDescription("Suspend a staff member")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      .addStringOption((o) => o.setName("duration").setDescription("Duration").setRequired(true))
      .addStringOption((o) => o.setName("reason").setDescription("Reason")),
    new SlashCommandBuilder()
      .setName("setup-verify")
      .setDescription("Post the server verification message")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
    new SlashCommandBuilder()
      .setName("mod-logs-channel")
      .setDescription("Set the mod logs channel")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addChannelOption((o) =>
        o
          .setName("channel")
          .setDescription("Log channel")
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true)
      ),
    new SlashCommandBuilder()
      .setName("appeal-channel")
      .setDescription("Set the appeal review channel")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addChannelOption((o) =>
        o
          .setName("channel")
          .setDescription("Appeal channel")
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true)
      ),
    new SlashCommandBuilder()
      .setName("nolinks")
      .setDescription("Manage link-restricted channels")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
      .addSubcommand((sc) =>
        sc
          .setName("add")
          .setDescription("Block non-GIF links in a channel")
          .addChannelOption((o) =>
            o
              .setName("channel")
              .setDescription("Channel")
              .addChannelTypes(ChannelType.GuildText)
              .setRequired(true)
          )
      )
      .addSubcommand((sc) =>
        sc
          .setName("remove")
          .setDescription("Allow links again in a channel")
          .addChannelOption((o) =>
            o
              .setName("channel")
              .setDescription("Channel")
              .addChannelTypes(ChannelType.GuildText)
              .setRequired(true)
          )
      )
      .addSubcommand((sc) =>
        sc.setName("list").setDescription("List link-restricted channels")
      )
      .addSubcommand((sc) =>
        sc
          .setName("reset")
          .setDescription("Reset a user's link-filter violation count")
          .addUserOption((o) => o.setName("member").setDescription("User").setRequired(true))
      ),
    new SlashCommandBuilder()
      .setName("reload")
      .setDescription("Resync slash commands (Founder only)")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
    new SlashCommandBuilder()
      .setName("allserverinfo")
      .setDescription("Founder-only inventory of all servers")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  ].map((cmd) => cmd.toJSON());
}

async function moderateBadLanguage(message: Message, configuredWords: string[]): Promise<boolean> {
  const original = stripDiscordMentions(message.content || "");
  if (!original.trim()) return false;
  const normalized = normalizeForFilter(original);
  const wordHits = findBadLanguageMatches(normalized, configuredWords);
  let bad = wordHits.length > 0;

  if (!bad && isNonviolentContactStatement(normalized)) return false;
  if (!bad) {
    const aiRes = await checkProfanityAI(original);
    bad = aiRes.isBad;
  }

  const familyInsult = containsDinoFamilyInsult(normalized);
  if (!bad && !familyInsult) return false;

  const isDm = !message.guild;
  const targetsBot =
    isDm ||
    Boolean(botClient?.user && message.mentions.has(botClient.user)) ||
    /^\s*(?:dino|bot)(?=\s|[,!?]|$)/i.test(message.content || "");

  if (familyInsult && !targetsBot) return false;
  const targetedAbuse = targetsBot && (bad || familyInsult);
  const scopeKey = targetedAbuse
    ? isDm
      ? "dino-dm"
      : `dino-${message.guild!.id}`
    : isDm
      ? "dm"
      : message.guild!.id;

  const strike = recordBadwordStrike(scopeKey, message.author.id);
  if (!isDm) {
    await message.delete().catch(() => null);
  }

  const blacklisted = targetedAbuse && strike >= 5;
  if (blacklisted) {
    addBlacklist({
      id: message.author.id,
      tag: message.author.tag,
      reason: "Repeated abusive language or family insults directed at Dino",
      date: new Date().toISOString(),
      automatic: true,
    });
  }

  const durationMinutes = Math.min(60, 30 + 15 * Math.max(0, strike - 4));
  let timeoutApplied = false;
  if (strike >= 4 && message.member?.moderatable) {
    await message.member
      .timeout(durationMinutes * 60_000, "AutoMod: repeated inappropriate language")
      .then(() => {
        timeoutApplied = true;
      })
      .catch(() => null);
  }
  if (timeoutApplied && !targetedAbuse) {
    resetBadwordStrikes(scopeKey, message.author.id);
  }

  const notice = blacklisted
    ? "Repeated abuse directed at Dino was detected. Dino access has been blocked."
    : strike >= 4 && timeoutApplied
      ? `Repeated violations were detected. You were timed out for ${durationMinutes} minutes.`
      : targetedAbuse
        ? `Please keep messages respectful. Dino-directed abuse recorded (strike ${strike}/5).`
        : `Please keep the conversation clean. This is strike ${strike}/4.`;

  const embed = new EmbedBuilder()
    .setTitle(isDm ? "Language Warning" : "Message Removed")
    .setColor(Colors.Red)
    .setDescription(
      isDm
        ? "This DM message was flagged by AutoMod."
        : `Your message in **${message.guild!.name}** was removed by AutoMod.`
    )
    .addFields({ name: "Notice", value: notice, inline: false });

  if (isDm) {
    await (message.channel as TextChannel).send({ embeds: [embed] }).catch(() => null);
  } else {
    await message.author.send({ embeds: [embed] }).catch(() => null);
    await logAction(
      message.guild,
      message.author.username,
      "Automod",
      `${targetedAbuse ? "Dino-directed abuse" : "Bad-language violation"} (strike ${strike}${blacklisted ? "; blacklisted" : ""})`,
      Colors.Red
    );
  }
  return true;
}

function findRoleByName(guild: Guild, name: string) {
  const target = name.trim().toLowerCase();
  if (!target) return null;
  return guild.roles.cache.find((r) => r.name.toLowerCase() === target) ?? null;
}

function extractRankFromText(text: string): { name: string; value: number } | null {
  const lower = text.toLowerCase();
  for (const [name, value] of Object.entries(ROLE_HIERARCHY)) {
    if (lower.includes(name.toLowerCase())) return { name, value };
  }
  return null;
}

async function handleNLCommand(
  message: Message,
  cmdText: string,
  token: string,
  allowAI = true
): Promise<void> {
  if (!message.guild || !message.member) return;
  const guild = message.guild;
  const author = message.member;
  const rank = getMemberRank(author);
  const target = message.mentions.members?.first() ?? null;
  const mentionedChannel = message.mentions.channels?.first() ?? null;
  const raw = cmdText.replace(/<@!?\d+>/g, "").replace(/<#\d+>/g, "").trim();
  const cl = cmdText.toLowerCase().trim();

  const noPerm = () => message.reply("You don't have permission for that.");
  const noTarget = () => message.reply("Please mention a valid member.");

  // ── General / Info ────────────────────────────────────────────────────────
  if (/^commands$/.test(cl)) {
    await message.reply({ embeds: [buildCommandsEmbed(rank)] });
    return;
  }
  if (/^ping$/.test(cl)) {
    await message.reply(`Pong! **${Math.round(botClient?.ws.ping ?? 0)}ms**`);
    return;
  }
  if (/^uptime$/.test(cl)) {
    await message.reply(`Bot uptime: **${formatUptime(Date.now() - startedAt)}**`);
    return;
  }
  if (/^bot\s*info$/.test(cl)) {
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle("Bot Information")
          .setColor(Colors.Green)
          .addFields(
            { name: "Name", value: botClient?.user?.username ?? "Dino", inline: true },
            { name: "Servers", value: String(botClient?.guilds.cache.size ?? 0), inline: true },
            { name: "Ping", value: `${Math.round(botClient?.ws.ping ?? 0)}ms`, inline: true },
            { name: "Uptime", value: formatUptime(Date.now() - startedAt), inline: true }
          ),
      ],
    });
    return;
  }
  if (/^server\s*info$/.test(cl)) {
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle(`Server Info: ${guild.name}`)
          .setColor(Colors.Blue)
          .addFields(
            { name: "Members", value: String(guild.memberCount), inline: true },
            { name: "Owner", value: `<@${guild.ownerId}>`, inline: true },
            { name: "Created", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:D>`, inline: true }
          ),
      ],
    });
    return;
  }
  if (/^user\s*info\b/.test(cl)) {
    const infoTarget = target ?? author;
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle(`User Info: ${infoTarget.user.tag}`)
          .setColor(Colors.Orange)
          .addFields(
            { name: "ID", value: infoTarget.id, inline: true },
            {
              name: "Joined",
              value: infoTarget.joinedTimestamp
                ? `<t:${Math.floor(infoTarget.joinedTimestamp / 1000)}:D>`
                : "Unknown",
              inline: true,
            },
            {
              name: "Account Created",
              value: `<t:${Math.floor(infoTarget.user.createdTimestamp / 1000)}:D>`,
              inline: true,
            }
          ),
      ],
    });
    return;
  }
  if (/^show\s+rules?$/.test(cl)) {
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle(`${guild.name} Rules`)
          .setColor(Colors.Blurple)
          .setDescription(
            [
              "1. Be respectful to all members and staff.",
              "2. No hate speech, slurs, harassment, or profanity.",
              "3. No spam, mass mentions, or unauthorized links.",
              "4. Follow Discord Terms of Service and staff instructions.",
            ].join("\n")
          ),
      ],
    });
    return;
  }
  if (/^support$/.test(cl)) {
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle("Support")
          .setColor(Colors.Blue)
          .addFields({ name: "Developer", value: "Ansh9534" }),
      ],
    });
    return;
  }
  if (/^afk\b/.test(cl)) {
    const reason = raw.replace(/^afk\s*/i, "").trim() || "No reason";
    afkMap.set(author.id, { reason, timestamp: Date.now() });
    await message.reply(`**${author.displayName}** is now AFK: **${reason}**`);
    return;
  }
  if (/^open\s+ticket$/.test(cl) || /^ticket\b/.test(cl)) {
    if (/close/.test(cl)) {
      if (
        message.channel &&
        "name" in message.channel &&
        String(message.channel.name).includes("ticket-")
      ) {
        await message.reply("Closing ticket...");
        setTimeout(() => message.channel.delete().catch(() => null), 1000);
      } else {
        await message.reply("Not a ticket channel.");
      }
      return;
    }
    const reason = raw.replace(/^(?:open\s+)?ticket\s*(?:open)?\s*/i, "").trim() || "General Support";
    const res = await openTicketChannel(guild, author.user, reason);
    await message.reply(res.message);
    return;
  }
  if (/^appealstatus\b/.test(cl)) {
    const idMatch = cl.match(/(\d{6,})/);
    if (!idMatch) {
      await message.reply("Provide an appeal ID. e.g. `Bot, appealstatus 1730000000`");
      return;
    }
    const aid = Number(idMatch[1]);
    const found = getStore().appeals.find((a) => a.appeal_id === aid && a.user_id === author.id);
    await message.reply(found ? `Appeal #${aid}: **${found.status.toUpperCase()}**` : "Appeal not found.");
    return;
  }
  if (/^appeal\b/.test(cl) && !/^appeal[\s-]?channel\b/.test(cl)) {
    const explanation = raw.replace(/^appeal\s*/i, "").trim();
    if (!explanation) {
      await message.reply("Include your appeal explanation. e.g. `Bot, appeal I was falsely muted`");
      return;
    }
    const appealId = Date.now();
    getStore().appeals.push({
      appeal_id: appealId,
      guild_id: guild.id,
      user_id: author.id,
      username: author.user.username,
      explanation,
      date: new Date().toISOString(),
      status: "pending",
    });
    persistStore();
    const chId = getGuildSettings(guild.id).appeal_channel_id;
    const ch = chId ? guild.channels.cache.get(chId) : null;
    if (ch && ch.isTextBased()) {
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`appeal_accept:${appealId}`)
          .setLabel("Accept")
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`appeal_deny:${appealId}`)
          .setLabel("Deny")
          .setStyle(ButtonStyle.Danger)
      );
      await (ch as TextChannel).send({
        embeds: [
          new EmbedBuilder()
            .setTitle("New Appeal")
            .setColor(Colors.Blue)
            .addFields(
              { name: "User", value: `${author} (${author.user.username})` },
              { name: "Explanation", value: explanation.slice(0, 1024) },
              { name: "Appeal ID", value: String(appealId) }
            ),
        ],
        components: [row],
      });
    }
    await message.reply(`Appeal submitted. ID: \`${appealId}\``);
    return;
  }
  if (/^ask\b/.test(cl)) {
    const q = cmdText.replace(/^ask\s*/i, "").trim();
    if (!q) {
      await message.reply("Provide a question. e.g. `Bot, ask What is Stepford Express?`");
      return;
    }
    try {
      const res = await askDino({ prompt: q, mode: "ask" });
      for (const chunk of splitForDiscord(res.answer)) {
        await message.reply(chunk);
      }
    } catch (err) {
      await message.reply(`AI error: ${err instanceof Error ? err.message : "Failed"}`);
    }
    return;
  }

  // ── Warnings / Strikes / Evidence ─────────────────────────────────────────
  if (/^warn\b/.test(cl)) {
    if (!isAuthorized(author, 2, PermissionFlagsBits.ManageMessages)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    if (!checkHierarchy(author, target)) {
      await message.reply("Hierarchy error.");
      return;
    }
    const reason = raw.replace(/^warn\s*/i, "").trim() || "No reason";
    const total = addWarning(target.id, reason, author.id);
    saveEvidence({
      guild_id: guild.id,
      user_id: target.id,
      user_tag: target.user.tag,
      action: "warn",
      reason,
      moderator_id: author.id,
      moderator_tag: author.user.tag,
    });
    await message.reply(`${target} warned for **${reason}** (Total warns: ${total})`);
    await logAction(guild, author.user.username, `Warn: ${target.user.tag}`, reason, Colors.Yellow);
    return;
  }
  if (/^clear\s+warnings?\b/.test(cl)) {
    if (!isAuthorized(author, 3, PermissionFlagsBits.ManageChannels)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    clearWarnings(target.id);
    await message.reply(`Cleared all warnings for ${target}.`);
    await logAction(guild, author.user.username, `Cleared warnings: ${target.user.tag}`, undefined, Colors.Green);
    return;
  }
  if (/^warnings?\b/.test(cl)) {
    if (!isAuthorized(author, 2, PermissionFlagsBits.ManageMessages)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    const warns = getStore().warns[target.id] ?? [];
    if (!warns.length) {
      await message.reply("No warnings.");
      return;
    }
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle(`Warnings for ${target.user.tag}`)
          .setColor(Colors.Yellow)
          .setDescription(warns.map((w, i) => `${i + 1}. ${w.reason}`).join("\n").slice(0, 3900)),
      ],
    });
    return;
  }
  if (/^strikes\b/.test(cl)) {
    if (!isAuthorized(author, 2, PermissionFlagsBits.ManageMessages)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    const bw = getBadwordStrikes(guild.id, target.id);
    const lv = getLinkViolations(guild.id, target.id);
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle(`Strike Report — ${target.user.tag}`)
          .setColor(Colors.Blue)
          .addFields(
            { name: "Bad-Language Strikes", value: `${bw} (resets after 1h)`, inline: true },
            { name: "Link-Filter Violations", value: `${lv} (persistent)`, inline: true }
          ),
      ],
    });
    return;
  }
  if (/^evidence\b/.test(cl)) {
    if (rank < 2) {
      await noPerm();
      return;
    }
    const rest = cl.replace(/^evidence\s*/, "").trim();
    if (rest.startsWith("clear")) {
      if (rank < 4) {
        await noPerm();
        return;
      }
      if (!target) {
        await noTarget();
        return;
      }
      const removed = clearEvidenceForUser(guild.id, target.id);
      await message.reply(`Cleared **${removed}** evidence record(s) for ${target}.`);
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    const records = getStore()
      .evidence.filter((e) => e.guild_id === guild.id && e.user_id === target.id)
      .slice(-10);
    if (!records.length) {
      await message.reply(`No evidence found for **${target.user.tag}**.`);
      return;
    }
    const lines = records.map(
      (e) =>
        `• **${e.action.toUpperCase()}** by ${e.moderator_tag}: ${e.reason}${e.duration ? ` (${e.duration})` : ""}`
    );
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle(`Evidence — ${target.user.tag}`)
          .setColor(Colors.Orange)
          .setDescription(lines.join("\n").slice(0, 3900)),
      ],
    });
    return;
  }

  // ── Duty ──────────────────────────────────────────────────────────────────
  if (/^(start[\s-]?duty|on[\s-]?duty|duty[\s-]?(start|on))$/.test(cl)) {
    if (rank < 2) {
      await noPerm();
      return;
    }
    const store = getStore();
    if (store.duty.active[author.id]) {
      await message.reply("You're already ON DUTY.");
      return;
    }
    store.duty.active[author.id] = {
      name: author.user.tag,
      display: author.displayName,
      start: new Date().toISOString(),
    };
    persistStore();
    await message.reply(`**${author.displayName}** is now **ON DUTY**.`);
    await logAction(guild, author.user.username, "On Duty", `${author} started a shift`, Colors.Green);
    return;
  }
  if (/^(end[\s-]?duty|off[\s-]?duty|duty[\s-]?(end|off))$/.test(cl)) {
    if (rank < 2) {
      await noPerm();
      return;
    }
    const store = getStore();
    const active = store.duty.active[author.id];
    if (!active) {
      await message.reply("You are not currently on duty.");
      return;
    }
    delete store.duty.active[author.id];
    const mins = Math.max(0, Math.floor((Date.now() - new Date(active.start).getTime()) / 60_000));
    store.duty.history.push({
      user_id: author.id,
      name: author.user.tag,
      start: active.start,
      end: new Date().toISOString(),
      minutes: mins,
    });
    persistStore();
    await message.reply(
      `**${author.displayName}** is now **OFF DUTY**. Shift: **${Math.floor(mins / 60)}h ${mins % 60}m**`
    );
    return;
  }
  if (/^(duty[\s-]?list|active[\s-]?staff|on[\s-]?duty[\s-]?list|who[\s'-]*s?\s+on\s+duty)$/.test(cl)) {
    const activeEntries = Object.values(getStore().duty.active);
    if (!activeEntries.length) {
      await message.reply("No staff are currently on duty.");
      return;
    }
    const list = activeEntries
      .map((entry) => {
        const mins = Math.max(0, Math.floor((Date.now() - new Date(entry.start).getTime()) / 60_000));
        return `- **${entry.display}** (${Math.floor(mins / 60)}h ${mins % 60}m)`;
      })
      .join("\n");
    await message.reply({
      embeds: [new EmbedBuilder().setTitle("Staff On Duty").setColor(Colors.Green).setDescription(list)],
    });
    return;
  }
  if (/^(my[\s-]?duty|duty[\s-]?stats?|duty[\s-]?history)$/.test(cl)) {
    if (rank < 2) {
      await noPerm();
      return;
    }
    const hist = getStore().duty.history.filter((h) => h.user_id === author.id);
    const totalMins = hist.reduce((sum, h) => sum + (h.minutes || 0), 0);
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle(`Duty Stats — ${author.displayName}`)
          .setColor(Colors.Blue)
          .addFields(
            { name: "Total Shifts", value: String(hist.length), inline: true },
            { name: "Total Time", value: `${Math.floor(totalMins / 60)}h ${totalMins % 60}m`, inline: true }
          ),
      ],
    });
    return;
  }

  // ── Channel / Utility (Mod+) ──────────────────────────────────────────────
  if (/^slow\s*mode\b/.test(cl)) {
    if (!isAuthorized(author, 3, PermissionFlagsBits.ManageChannels)) {
      await noPerm();
      return;
    }
    const m = cl.match(/(\d+)/);
    const seconds = Math.max(0, Math.min(21600, m ? parseInt(m[1], 10) : 0));
    if (message.channel.type === ChannelType.GuildText) {
      await message.channel.setRateLimitPerUser(seconds);
      await message.reply(`Slowmode set to **${seconds}s**.`);
    }
    return;
  }
  if (/^nickname\b/.test(cl)) {
    if (!isAuthorized(author, 3, PermissionFlagsBits.ManageChannels)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    const newName = raw.replace(/^nickname\s*/i, "").trim();
    if (!newName) {
      await message.reply("Provide a new nickname.");
      return;
    }
    await target.setNickname(newName.slice(0, 32));
    await message.reply(`Nickname updated for ${target}.`);
    return;
  }
  if (/^say\s+/.test(cl)) {
    if (rank < 3) {
      await noPerm();
      return;
    }
    const text = neutralizeMassMentions(cmdText.replace(/^say\s+/i, "").trim());
    if (!text) {
      await message.reply("Provide a message to send.");
      return;
    }
    const dest = (mentionedChannel && mentionedChannel.isTextBased()
      ? mentionedChannel
      : message.channel) as TextChannel;
    await dest.send({ content: text, allowedMentions: { parse: [] } });
    return;
  }
  if (/^clear\b/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.ManageChannels)) {
      await noPerm();
      return;
    }
    const m = cl.match(/(\d+)/);
    const amount = m ? parseInt(m[1], 10) : 0;
    if (amount < 1 || amount > 100 || message.channel.type !== ChannelType.GuildText) {
      await message.reply("Amount must be 1–100.");
      return;
    }
    const deleted = await message.channel.bulkDelete(amount, true);
    await message.reply(`Deleted **${deleted.size}** messages.`);
    return;
  }
  if (/^lock$/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.ManageChannels)) {
      await noPerm();
      return;
    }
    const ch = (mentionedChannel ?? message.channel) as TextChannel;
    await ch.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: false });
    await message.reply(`Locked ${ch}.`);
    return;
  }
  if (/^unlock$/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.ManageChannels)) {
      await noPerm();
      return;
    }
    const ch = (mentionedChannel ?? message.channel) as TextChannel;
    await ch.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: true });
    await message.reply(`Unlocked ${ch}.`);
    return;
  }
  if (/^(lockdown|raid[\s-]?lockdown|lock[\s-]?all|lock[\s-]?server)$/.test(cl)) {
    if (rank < 4) {
      await noPerm();
      return;
    }
    let locked = 0;
    for (const ch of guild.channels.cache.values()) {
      if (ch.type === ChannelType.GuildText) {
        await ch.permissionOverwrites
          .edit(guild.roles.everyone, { SendMessages: false })
          .then(() => locked++)
          .catch(() => null);
      }
    }
    await message.reply(`**SERVER LOCKDOWN ACTIVE** — ${locked} channels locked.`);
    await logAction(guild, author.user.username, "LOCKDOWN", `Channels locked: ${locked}`, Colors.DarkRed);
    return;
  }
  if (/^(unlockdown|lift[\s-]?lockdown|unlock[\s-]?all|unlock[\s-]?server)$/.test(cl)) {
    if (rank < 4) {
      await noPerm();
      return;
    }
    let unlocked = 0;
    for (const ch of guild.channels.cache.values()) {
      if (ch.type === ChannelType.GuildText) {
        await ch.permissionOverwrites
          .edit(guild.roles.everyone, { SendMessages: null })
          .then(() => unlocked++)
          .catch(() => null);
      }
    }
    await message.reply(`Lockdown lifted — **${unlocked}** channels unlocked.`);
    return;
  }
  if (/^announce\b/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.ManageChannels)) {
      await noPerm();
      return;
    }
    const text = neutralizeMassMentions(cmdText.replace(/^announce\s*/i, "").trim());
    const ch = guild.channels.cache.find((c) => c.name === "announcements" && c.isTextBased());
    if (!ch) {
      await message.reply("No #announcements channel found.");
      return;
    }
    await (ch as TextChannel).send({
      embeds: [
        new EmbedBuilder()
          .setTitle("Announcement")
          .setColor(Colors.Gold)
          .setDescription(text)
          .setFooter({ text: `By ${author.user.username}` }),
      ],
    });
    await message.reply("Announcement sent!");
    return;
  }

  // ── Voice Channel ─────────────────────────────────────────────────────────
  if (/^vc\s*(lock|unlock|mute|unmute)\b/.test(cl)) {
    if (rank < 3) {
      await noPerm();
      return;
    }
    const vc = author.voice?.channel;
    if (!vc || vc.type !== ChannelType.GuildVoice) {
      await message.reply("Join a voice channel first.");
      return;
    }
    const sub = cl.match(/^vc\s*(lock|unlock|mute|unmute)/)?.[1];
    const vch = vc as VoiceChannel;
    if (sub === "lock") {
      await vch.permissionOverwrites.edit(guild.roles.everyone, { Connect: false });
      await message.reply(`Voice channel **${vch.name}** locked.`);
    } else if (sub === "unlock") {
      await vch.permissionOverwrites.edit(guild.roles.everyone, { Connect: true });
      await message.reply(`Voice channel **${vch.name}** unlocked.`);
    } else if (sub === "mute" || sub === "unmute") {
      const shouldMute = sub === "mute";
      let affected = 0;
      for (const m of vch.members.values()) {
        if (m.id === author.id) continue;
        await m.voice.setMute(shouldMute).then(() => affected++).catch(() => null);
      }
      await message.reply(`${shouldMute ? "Muted" : "Unmuted"} **${affected}** member(s) in **${vch.name}**.`);
    }
    return;
  }

  // ── Attendance ────────────────────────────────────────────────────────────
  if (/^attendance\b/.test(cl)) {
    if (rank < 3) {
      await noPerm();
      return;
    }
    const rest = cl.replace(/^attendance\s*/, "").trim();
    const key = `att_${guild.id}`;
    if (rest.startsWith("start")) {
      const name = raw.replace(/^attendance\s*start\s*/i, "").trim() || "Attendance Session";
      attendanceMap.set(key, {
        name,
        startedBy: author.user.tag,
        start: new Date().toISOString(),
        present: [],
      });
      await message.reply(`**${name}** started! Use \`Bot attendance @user\` to mark present.`);
      return;
    }
    if (rest.startsWith("end")) {
      const session = attendanceMap.get(key);
      if (!session) {
        await message.reply("No active attendance session.");
        return;
      }
      attendanceMap.delete(key);
      await message.reply(`Session **${session.name}** ended — **${session.present.length}** present.`);
      return;
    }
    if (rest.startsWith("list")) {
      const session = attendanceMap.get(key);
      if (!session) {
        await message.reply("No active attendance session.");
        return;
      }
      await message.reply(`**${session.name}**: ${session.present.join(", ") || "None yet"}`);
      return;
    }
    if (target) {
      const session = attendanceMap.get(key);
      if (!session) {
        await message.reply("Start a session first with `Bot attendance start [name]`.");
        return;
      }
      if (!session.present.includes(target.displayName)) session.present.push(target.displayName);
      await message.reply(`**${target.displayName}** marked present.`);
      return;
    }
  }

  // ── Kick / Ban / Tempban / Unban / Mute / Unmute ──────────────────────────
  if (/^kick\b/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.KickMembers)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    if (!checkHierarchy(author, target)) {
      await message.reply("Hierarchy error.");
      return;
    }
    const reason = raw.replace(/^kick\s*/i, "").trim() || "No reason";
    await target.kick(reason);
    saveEvidence({
      guild_id: guild.id,
      user_id: target.id,
      user_tag: target.user.tag,
      action: "kick",
      reason,
      moderator_id: author.id,
      moderator_tag: author.user.tag,
    });
    await message.reply(`${target.user.tag} kicked.`);
    return;
  }
  if (/^temp\s*ban\b/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.BanMembers)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    if (!checkHierarchy(author, target)) {
      await message.reply("Hierarchy error.");
      return;
    }
    const dur = parseDuration(raw);
    const reason =
      raw
        .replace(/^temp\s*ban\s*/i, "")
        .replace(/\d+\s*(?:s(?:ec)?|m(?:in)?|h(?:r|our)?|d(?:ay)?)s?\b/i, "")
        .trim() || "No reason";
    await guild.members.ban(target.id, { reason: `Tempban (${dur.label}): ${reason}` });
    getStore().scheduled_tasks.push({
      type: "unban",
      user_id: target.id,
      guild_id: guild.id,
      run_at: Date.now() / 1000 + dur.seconds,
    });
    persistStore();
    saveEvidence({
      guild_id: guild.id,
      user_id: target.id,
      user_tag: target.user.tag,
      action: "tempban",
      reason,
      duration: dur.label,
      moderator_id: author.id,
      moderator_tag: author.user.tag,
    });
    await message.reply(`**${target.user.tag}** temp-banned for **${dur.label}**.`);
    return;
  }
  if (/^ban\b/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.BanMembers)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    if (!checkHierarchy(author, target)) {
      await message.reply("Hierarchy error.");
      return;
    }
    const reason = raw.replace(/^ban\s*/i, "").trim() || "No reason";
    await guild.members.ban(target.id, { reason });
    saveEvidence({
      guild_id: guild.id,
      user_id: target.id,
      user_tag: target.user.tag,
      action: "ban",
      reason,
      moderator_id: author.id,
      moderator_tag: author.user.tag,
    });
    await message.reply(`${target.user.tag} has been banned.`);
    return;
  }
  if (/^unban\b/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.BanMembers)) {
      await noPerm();
      return;
    }
    const uid = raw.match(/\d{15,22}/)?.[0];
    if (!uid) {
      await message.reply("Provide a valid Discord user ID.");
      return;
    }
    await guild.members.unban(uid);
    await message.reply(`Unbanned \`${uid}\`.`);
    return;
  }
  if (/^mute\b/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.ModerateMembers)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    if (!checkHierarchy(author, target)) {
      await message.reply("Hierarchy error.");
      return;
    }
    const dur = parseDuration(raw);
    await target.timeout(dur.seconds * 1000, `Muted by ${author.user.tag}`);
    getStore().scheduled_tasks.push({
      type: "unmute",
      user_id: target.id,
      guild_id: guild.id,
      run_at: Date.now() / 1000 + dur.seconds,
    });
    persistStore();
    saveEvidence({
      guild_id: guild.id,
      user_id: target.id,
      user_tag: target.user.tag,
      action: "mute",
      reason: "Timeout",
      duration: dur.label,
      moderator_id: author.id,
      moderator_tag: author.user.tag,
    });
    await message.reply(`${target.user.tag} muted for **${dur.label}**.`);
    return;
  }
  if (/^unmute\b/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.ModerateMembers)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    await target.timeout(null, `Unmuted by ${author.user.tag}`);
    await message.reply(`${target} unmuted.`);
    return;
  }

  // ── Roles ─────────────────────────────────────────────────────────────────
  if (/^temprole\b/.test(cl)) {
    if (!isAuthorized(author, 3, PermissionFlagsBits.ManageRoles)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    const dur = parseDuration(raw);
    const roleName = raw
      .replace(/^temprole\s*/i, "")
      .replace(/\d+\s*(?:s(?:ec)?|m(?:in)?|h(?:r|our)?|d(?:ay)?)s?\b/i, "")
      .trim();
    const role = findRoleByName(guild, roleName);
    if (!role) {
      await message.reply("Role not found.");
      return;
    }
    await target.roles.add(role);
    getStore().scheduled_tasks.push({
      type: "remove_role",
      user_id: target.id,
      guild_id: guild.id,
      role_id: role.id,
      run_at: Date.now() / 1000 + dur.seconds,
    });
    persistStore();
    await message.reply(`Added **${role.name}** to ${target} for **${dur.label}**.`);
    return;
  }
  if (/^addrole\b/.test(cl) || /^give\b.+\brole\b/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.ManageRoles)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    const roleName = raw
      .replace(/^addrole\s*/i, "")
      .replace(/^give\s*/i, "")
      .replace(/\b(?:the\s+)?role\b/gi, "")
      .trim();
    const role = findRoleByName(guild, roleName);
    if (!role) {
      await message.reply("Role not found.");
      return;
    }
    await target.roles.add(role);
    await message.reply(`Added **${role.name}** to ${target}.`);
    return;
  }
  if (/^removerole\b/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.ManageRoles)) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    const roleName = raw.replace(/^removerole\s*/i, "").trim();
    const role = findRoleByName(guild, roleName);
    if (!role) {
      await message.reply("Role not found.");
      return;
    }
    await target.roles.remove(role);
    await message.reply(`Removed **${role.name}** from ${target}.`);
    return;
  }

  // ── NoLinks ───────────────────────────────────────────────────────────────
  if (/^no\s*links?\b/.test(cl)) {
    if (!isAuthorized(author, 4, PermissionFlagsBits.ManageChannels)) {
      await noPerm();
      return;
    }
    const store = getStore();
    if (!store.link_channels[guild.id]) store.link_channels[guild.id] = [];
    const rest = cl.replace(/^no\s*links?\s*/, "").trim();
    if (rest.startsWith("list")) {
      const ids = store.link_channels[guild.id];
      await message.reply(ids.length ? ids.map((id) => `<#${id}>`).join("\n") : "No restricted channels.");
      return;
    }
    if (rest.startsWith("reset")) {
      if (!target) {
        await noTarget();
        return;
      }
      resetLinkViolations(guild.id, target.id);
      await message.reply(`Reset link violations for ${target}.`);
      return;
    }
    const chIds = Array.from(message.mentions.channels.keys());
    const targets = chIds.length ? chIds : [message.channel.id];
    if (rest.startsWith("remove")) {
      store.link_channels[guild.id] = store.link_channels[guild.id].filter((id) => !targets.includes(id));
      persistStore();
      await message.reply(`Links allowed again in ${targets.map((id) => `<#${id}>`).join(", ")}.`);
      return;
    }
    for (const id of targets) {
      if (!store.link_channels[guild.id].includes(id)) store.link_channels[guild.id].push(id);
    }
    persistStore();
    await message.reply(`Links blocked in ${targets.map((id) => `<#${id}>`).join(", ")}.`);
    return;
  }

  // ── Blacklist / Whitelist / Hierarchy ─────────────────────────────────────
  if (/^blacklistinfo$/.test(cl)) {
    if (rank < 4) {
      await noPerm();
      return;
    }
    const list = getStore().blacklist;
    await message.reply(
      list.length ? list.slice(0, 20).map((b) => `- ${b.tag} (${b.id})`).join("\n") : "No blacklisted users."
    );
    return;
  }
  if (/^unblacklist\b/.test(cl)) {
    if (rank < 4) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    const removed = removeBlacklist(target.id);
    await message.reply(removed ? `**${target.user.tag}** unblacklisted.` : "Not blacklisted.");
    return;
  }
  if (/^blacklist\b/.test(cl)) {
    if (rank < 4) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    const reason = raw.replace(/^blacklist\s*/i, "").trim() || "No reason";
    addBlacklist({
      id: target.id,
      tag: target.user.tag,
      reason,
      date: new Date().toISOString(),
      by: author.id,
    });
    await message.reply(`**${target.user.tag}** blacklisted.`);
    return;
  }
  if (/^whitelistinfo$/.test(cl)) {
    if (rank < 6) {
      await noPerm();
      return;
    }
    const list = getStore().whitelist;
    await message.reply(
      list.length ? list.slice(0, 20).map((w) => `- <@${w.id}>: ${w.roleName}`).join("\n") : "No whitelisted users."
    );
    return;
  }
  if (/^unwhitelistinfo$/.test(cl)) {
    if (rank < 6) {
      await noPerm();
      return;
    }
    const whitelisted = new Set(getStore().whitelist.map((w) => String(w.id)));
    const nonWl = guild.members.cache
      .filter((m) => !m.user.bot && !whitelisted.has(m.id))
      .map((m) => `- ${m.user.tag} (${m.id})`)
      .slice(0, 20);
    await message.reply(nonWl.length ? nonWl.join("\n") : "All cached members are whitelisted.");
    return;
  }
  if (/^unwhitelist\b/.test(cl)) {
    if (rank < 6) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    const ok = removeWhitelist(target.id);
    await message.reply(ok ? `${target.user.tag} removed from whitelist.` : "Not whitelisted.");
    return;
  }
  if (/^(whitelist|promote|demote|transfer)\b/.test(cl)) {
    if (rank < 6) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    if (/^(promote|demote|transfer)\b/.test(cl) && getStore().ranklocks[target.id]) {
      await message.reply(`**${target.user.tag}**'s rank is locked.`);
      return;
    }
    const parsed = extractRankFromText(raw);
    if (!parsed) {
      await message.reply("Specify a valid rank (Trial Mod, Moderator, Senior Mod, Owner, Founder).");
      return;
    }
    setWhitelist({ id: target.id, rank: parsed.value, roleName: parsed.name, tag: target.user.tag });
    await message.reply(`**${target.user.tag}** set to **${parsed.name}**.`);
    return;
  }
  if (/^ranklock\b/.test(cl)) {
    if (rank < 6) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    const store = getStore();
    store.ranklocks[target.id] = !store.ranklocks[target.id];
    persistStore();
    await message.reply(
      `Rank lock for **${target.user.tag}** is now **${store.ranklocks[target.id] ? "LOCKED" : "UNLOCKED"}**.`
    );
    return;
  }
  if (/^suspend\b/.test(cl)) {
    if (rank < 6) {
      await noPerm();
      return;
    }
    if (!target) {
      await noTarget();
      return;
    }
    const dur = parseDuration(raw);
    getStore().suspensions.push({
      user_id: target.id,
      user_tag: target.user.tag,
      duration: dur.label,
      by: author.id,
      date: new Date().toISOString(),
    });
    persistStore();
    await message.reply(`**${target.user.tag}** suspended for **${dur.label}**.`);
    return;
  }

  // ── Owner Config & Founder ────────────────────────────────────────────────
  if (/^mod[\s-]?logs[\s-]?channel\b/.test(cl)) {
    if (!isAuthorized(author, 6, PermissionFlagsBits.Administrator)) {
      await noPerm();
      return;
    }
    if (!mentionedChannel) {
      await message.reply("Mention a text channel.");
      return;
    }
    setGuildSettings(guild.id, { mod_logs_channel_id: mentionedChannel.id });
    await message.reply(`Mod logs enabled in <#${mentionedChannel.id}>.`);
    return;
  }
  if (/^appeal[\s-]?channel\b/.test(cl)) {
    if (!isAuthorized(author, 6, PermissionFlagsBits.Administrator)) {
      await noPerm();
      return;
    }
    if (!mentionedChannel) {
      await message.reply("Mention a text channel.");
      return;
    }
    setGuildSettings(guild.id, { appeal_channel_id: mentionedChannel.id });
    await message.reply(`Appeal channel set to <#${mentionedChannel.id}>.`);
    return;
  }
  if (/^setup[\s-]?verify$/.test(cl)) {
    if (rank < 6 || message.channel.type !== ChannelType.GuildText) {
      await noPerm();
      return;
    }
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId("verify_button_unique")
        .setLabel("Verify Me")
        .setStyle(ButtonStyle.Success)
    );
    await message.channel.send({
      embeds: [
        new EmbedBuilder()
          .setTitle("Server Verification")
          .setColor(Colors.Blue)
          .setDescription("Click **Verify Me** below to complete the 3-step challenge."),
      ],
      components: [row],
    });
    return;
  }
  if (/^reload$/.test(cl)) {
    if (rank < 7 || !botClient?.user) {
      await message.reply("Only Founders can reload.");
      return;
    }
    const commands = buildSlashCommands();
    const rest = new REST({ version: "10" }).setToken(token);
    await rest.put(Routes.applicationCommands(botClient.user.id), { body: commands });
    syncedCommandsCount = commands.length;
    await message.reply(`Resynced ${syncedCommandsCount} command(s).`);
    return;
  }

  // ── AI NL Command Fallback ────────────────────────────────────────────────
  if (allowAI) {
    const interpreted = await interpretNLCommand(cmdText);
    if (interpreted) {
      await message.reply(`Understood: \`Bot ${interpreted}\``);
      await handleNLCommand(message, interpreted, token, false);
      return;
    }
  }

  await message.reply(
    `Unknown command \`Bot, ${cmdText.slice(0, 50)}\`. Type \`Bot, commands\` to see available commands.`
  );
}

export function stopDiscordBot(): void {
  if (statusTimeout) {
    clearTimeout(statusTimeout);
    statusTimeout = null;
  }
  if (activityInterval) {
    clearInterval(activityInterval);
    activityInterval = null;
  }
  if (timersInterval) {
    clearInterval(timersInterval);
    timersInterval = null;
  }
  if (sweepInterval) {
    clearInterval(sweepInterval);
    sweepInterval = null;
  }
  if (botClient) {
    botClient.destroy();
    botClient = null;
  }
  flushStore();
}

export async function startDiscordBot(): Promise<boolean> {
  const token = process.env.DISCORD_TOKEN?.trim();
  if (!token) {
    console.error("[Bot] DISCORD_TOKEN is not set. Add it to your environment or .env file.");
    return false;
  }

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.GuildModeration,
      GatewayIntentBits.GuildVoiceStates,
    ],
    partials: [Partials.Channel],
    allowedMentions: { parse: [] },
    makeCache: Options.cacheWithLimits({
      MessageManager: 25,
      ReactionManager: 0,
      ReactionUserManager: 0,
      PresenceManager: 0,
      ThreadManager: 10,
      ThreadMemberManager: 0,
      StageInstanceManager: 0,
      GuildScheduledEventManager: 0,
      AutoModerationRuleManager: 0,
      GuildInviteManager: 0,
      GuildStickerManager: 0,
      GuildBanManager: 0,
      UserManager: {
        maxSize: 200,
        keepOverLimit: (user) => user.id === user.client.user?.id,
      },
      GuildMemberManager: {
        maxSize: 200,
        keepOverLimit: (member) => member.id === member.client.user?.id,
      },
    }),
    sweepers: {
      messages: { interval: 300, lifetime: 600 },
      threads: { interval: 600, lifetime: 1800 },
      users: {
        interval: 600,
        filter: () => (user) => user.id !== user.client.user?.id,
      },
    },
  });
  botClient = client;

  client.once("clientReady", async () => {
    console.log(`[Bot] Online as ${client.user?.tag}`);
    await applyPresence();
    schedulePresenceRotation();
    scheduleTimersLoop();
    scheduleMemorySweeper();

    try {
      const commands = buildSlashCommands();
      const rest = new REST({ version: "10" }).setToken(token);
      if (client.user?.id) {
        await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
        syncedCommandsCount = commands.length;
        console.log(`[Bot] Synced ${syncedCommandsCount} slash command(s).`);
      }
    } catch (err) {
      console.error("[Bot] Slash command sync failed:", err instanceof Error ? err.message : err);
    }
  });

  client.on("guildMemberAdd", async (member) => {
    const joinRole = member.guild.roles.cache.get(JOIN_ROLE_ID);
    if (joinRole) await member.roles.add(joinRole).catch(() => null);

    const cfg = getGuildSettings(member.guild.id);
    const ch =
      (cfg.welcome_channel_id ? member.guild.channels.cache.get(cfg.welcome_channel_id) : null) ??
      member.guild.channels.cache.find((c) => c.name === "welcome" && c.isTextBased());
    if (ch && ch.isTextBased()) {
      const template = cfg.welcome_message || `Welcome ${member} to **${member.guild.name}**!`;
      const desc = template
        .replaceAll("{user}", `${member}`)
        .replaceAll("{server}", member.guild.name);
      const embed = new EmbedBuilder()
        .setTitle("New Member Joined!")
        .setColor(Colors.Green)
        .setDescription(desc)
        .addFields({
          name: "Member Count",
          value: `You are member **${member.guild.memberCount}**!`,
          inline: false,
        })
        .setTimestamp();
      await (ch as TextChannel).send({ embeds: [embed] }).catch(() => null);
    }

    await logAction(
      member.guild,
      "System",
      `Member joined: ${member.user.tag}`,
      `Total members: ${member.guild.memberCount}`,
      Colors.Green
    );

    const now = Date.now() / 1000;
    const joins = (recentJoinsMap.get(member.guild.id) ?? []).filter((t) => now - t < 10);
    joins.push(now);
    recentJoinsMap.set(member.guild.id, joins);
    if (joins.length >= 5) {
      recentJoinsMap.set(member.guild.id, []);
      for (const c of member.guild.channels.cache.values()) {
        if (c.type === ChannelType.GuildText) {
          await c.permissionOverwrites
            .edit(member.guild.roles.everyone, { SendMessages: false })
            .catch(() => null);
        }
      }
      await logAction(
        member.guild,
        "System",
        "ANTI-RAID ALERT",
        "5+ members joined in 10 seconds. Text channels auto-locked.",
        Colors.DarkRed
      );
    }
  });

  client.on("messageDelete", async (msg) => {
    if (!msg.guild || msg.author?.bot) return;
    await logAction(
      msg.guild,
      msg.author?.username ?? "Unknown",
      "Message deleted",
      `Content: ${(msg.content ?? "").slice(0, 100)}`,
      Colors.Red
    );
  });

  client.on("messageUpdate", async (oldMsg, newMsg) => {
    if (!oldMsg.guild || oldMsg.author?.bot || oldMsg.content === newMsg.content) return;
    await logAction(
      oldMsg.guild,
      oldMsg.author?.username ?? "Unknown",
      "Message edited",
      `Old: ${(oldMsg.content ?? "").slice(0, 50)} -> New: ${(newMsg.content ?? "").slice(0, 50)}`,
      Colors.Gold
    );
  });

  client.on("messageCreate", async (message) => {
    if (message.author.bot) return;
    const blacklisted = isBlacklisted(message.author.id);
    const targetsBot =
      !message.guild ||
      /^\s*(?:dino|bot)(?=\s|[,!?]|$)/i.test(message.content || "") ||
      Boolean(client.user && message.mentions.has(client.user));

    if (blacklisted && targetsBot) {
      await message.reply("You are blacklisted from using commands and Dino.").catch(() => null);
      return;
    }
    if (blacklisted) return;

    const automod = getStore().automod;
    if (await moderateBadLanguage(message, automod.badWords)) return;

    // Prefix !ask command (preserved from original Python bot)
    if (message.content.trim().toLowerCase().startsWith("!ask ")) {
      const q = message.content.trim().slice(5).trim();
      if (q) {
        try {
          const res = await askDino({ prompt: q, mode: "ask" });
          for (const chunk of splitForDiscord(res.answer)) {
            await message.reply(chunk).catch(() => null);
          }
        } catch (err) {
          await message
            .reply(`AI error: ${err instanceof Error ? err.message : "Failed"}`)
            .catch(() => null);
        }
        return;
      }
    }

    if (!message.guild) {
      if (isInternalAiRequest(message.content)) {
        const res = await askDino({ prompt: message.content, mode: "chat" });
        await message.reply(res.answer).catch(() => null);
        return;
      }
      try {
        const imgAtt = message.attachments.find((a) => a.contentType?.startsWith("image/"));
        let imageBase64: string | undefined;
        let imageMimeType: string | undefined;
        if (imgAtt?.url && (imgAtt.size ?? 0) <= 4 * 1024 * 1024) {
          const imgRes = await fetch(imgAtt.url, { signal: AbortSignal.timeout(7000) });
          if (imgRes.ok) {
            const buf = Buffer.from(await imgRes.arrayBuffer());
            imageBase64 = buf.toString("base64");
            imageMimeType = imgAtt.contentType ?? "image/png";
          }
        }
        const res = await askDino({
          prompt: message.content,
          mode: "chat",
          imageBase64,
          imageMimeType,
        });
        for (const chunk of splitForDiscord(res.answer)) {
          await message.reply(chunk).catch(() => null);
        }
      } catch {
        // Ignore transient AI failure in DM
      }
      return;
    }

    // DM handoff check
    if (
      targetsBot &&
      isDmRequest(message.content.replace(/<@!?\d+>/g, "").replace(/^(?:dino|bot)[,\s!?]*/i, ""))
    ) {
      const dm = await message.author.createDM().catch(() => null);
      if (!dm) {
        await message
          .reply("I couldn't open your DMs. Please enable DMs for this server.")
          .catch(() => null);
        return;
      }
      const res = await askDino({ prompt: "", nameOnly: true, mode: "chat" });
      await dm.send(res.answer).catch(() => null);
      return;
    }

    // Automod extra checks
    if (automod.enabled) {
      const content = message.content || "";
      if (automod.caps && content.length > 10) {
        const letters = content.replace(/[^a-zA-Z]/g, "");
        const upper = letters.replace(/[^A-Z]/g, "").length;
        if (letters.length > 0 && upper / letters.length > 0.7) {
          await message.delete().catch(() => null);
          await logAction(message.guild, message.author.username, "Automod", "Caps abuse", Colors.Red);
          return;
        }
      }
      if (automod.links && /(https?:\/\/|www\.)/i.test(content)) {
        await message.delete().catch(() => null);
        await logAction(message.guild, message.author.username, "Automod", "Link blocked", Colors.Red);
        return;
      }
      if (message.mentions.users.size > automod.max_mentions) {
        await message.delete().catch(() => null);
        await logAction(
          message.guild,
          message.author.username,
          "Automod",
          "Too many mentions",
          Colors.Red
        );
        return;
      }
    }

    // Link filter restricted channels (GIFs exempt)
    const lockedChannels = getStore().link_channels[message.guild.id] ?? [];
    if (lockedChannels.includes(message.channel.id) && containsNonGifLink(message.content || "")) {
      await message.delete().catch(() => null);
      const strike = recordLinkViolation(message.guild.id, message.author.id);
      if (strike >= 5 && message.member?.kickable) {
        await message.member.kick(`Link filter: ${strike}th violation`).catch(() => null);
        saveEvidence({
          guild_id: message.guild.id,
          user_id: message.author.id,
          user_tag: message.author.tag,
          action: "kick",
          reason: `Link filter: violation #${strike}`,
          moderator_id: client.user?.id ?? "0",
          moderator_tag: client.user?.tag ?? "Dino",
        });
      } else if (strike === 3 && message.member?.moderatable) {
        await message.member.timeout(3600_000, "Link filter: 3rd violation").catch(() => null);
      }
      await logAction(
        message.guild,
        message.author.username,
        "Link Filter",
        `Violation #${strike} in #${(message.channel as TextChannel).name}`,
        strike >= 3 ? Colors.Orange : Colors.Red
      );
      return;
    }

    // AFK checks
    const back = afkMap.get(message.author.id);
    if (back) {
      afkMap.delete(message.author.id);
      await message
        .reply(`Welcome back ${message.author}! Away for ${formatUptime(Date.now() - back.timestamp)}`)
        .catch(() => null);
    }
    for (const mentioned of message.mentions.users.values()) {
      const info = afkMap.get(mentioned.id);
      if (info) {
        await message
          .reply(`**${mentioned.username}** is AFK: **${info.reason}**`)
          .catch(() => null);
      }
    }

    // Direct Dino mention
    const dinoMatch = (message.content || "").match(/^\s*dino(?=\s|[,!?]|$)/i);
    if (
      dinoMatch ||
      (client.user && message.mentions.has(client.user) && !/^bot[\s,]/i.test(message.content))
    ) {
      const prompt = dinoMatch
        ? message.content.slice(dinoMatch[0].length).replace(/^[\s,!?]+/, "")
        : message.content.replace(new RegExp(`<@!?${client.user?.id}>`, "g"), "").trim();
      try {
        const res = await askDino({ prompt, nameOnly: !prompt, mode: "chat" });
        for (const chunk of splitForDiscord(res.answer)) {
          await message.reply(chunk).catch(() => null);
        }
        recordServerActivity(
          message.guild.id,
          "message",
          "Replied to user",
          (message.channel as TextChannel).name
        );
      } catch {
        // Ignore transient AI failure
      }
      return;
    }

    // NL Bot commands
    if (/^bot[\s,]/i.test(message.content.trim())) {
      const cmdText = message.content.trim().replace(/^bot[\s,]+/i, "").trim();
      await handleNLCommand(message, cmdText, token);
      recordServerActivity(
        message.guild.id,
        "command_message",
        `Handled Bot command: ${cmdText.split(/\s+/)[0] ?? ""}`,
        (message.channel as TextChannel).name,
        `Bot, ${cmdText.split(/\s+/)[0] ?? ""}`
      );
    }
  });

  client.on("interactionCreate", async (interaction) => {
    try {
      if (isBlacklisted(interaction.user.id)) {
        if (interaction.isRepliable()) {
          await interaction.reply({ content: "You are blacklisted from using Dino.", ephemeral: true });
        }
        return;
      }

      // Buttons
      if (interaction.isButton()) {
        if (interaction.customId === "verify_button_unique") {
          const info = verifyAttempts.get(interaction.user.id) ?? { count: 0, lockedUntil: 0 };
          if (Date.now() < info.lockedUntil) {
            const mins = Math.ceil((info.lockedUntil - Date.now()) / 60_000);
            await interaction.reply({
              content: `Too many failed attempts. Wait **${mins} minute(s)** before retrying.`,
              ephemeral: true,
            });
            return;
          }
          const ch = createVerifyChallenge();
          if (pendingChallenges.size >= MAX_PENDING_CHALLENGES) {
            const oldest = pendingChallenges.keys().next().value;
            if (oldest !== undefined) pendingChallenges.delete(oldest);
          }
          pendingChallenges.set(ch.id, {
            code: ch.code,
            mathA: ch.mathA,
            puzzleA: ch.puzzleA,
            expiresAt: ch.expiresAt,
          });
          const embed = new EmbedBuilder()
            .setColor(Colors.Blurple)
            .setTitle("Verification Required")
            .setDescription(
              `1. Code: \`${ch.code}\`\n2. Math: **${ch.mathQ} = ?**\n3. Puzzle: **${ch.puzzleQ}**\n\nExpires in 65 seconds.`
            );
          const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(`open_verify_modal:${ch.id}`)
              .setLabel("Open Answer Form")
              .setStyle(ButtonStyle.Primary)
          );
          await interaction.reply({ embeds: [embed], components: [row], ephemeral: true });
          return;
        }

        if (interaction.customId.startsWith("open_verify_modal:")) {
          const cid = interaction.customId.split(":")[1];
          const ch = pendingChallenges.get(cid);
          if (!ch || Date.now() > ch.expiresAt) {
            pendingChallenges.delete(cid);
            await interaction.reply({
              content: "Challenge expired. Click **Verify Me** for a fresh challenge.",
              ephemeral: true,
            });
            return;
          }
          const modal = new ModalBuilder()
            .setCustomId(`verify_modal:${cid}`)
            .setTitle("Server Verification")
            .addComponents(
              new ActionRowBuilder<TextInputBuilder>().addComponents(
                new TextInputBuilder()
                  .setCustomId("code")
                  .setLabel("8-character code")
                  .setStyle(TextInputStyle.Short)
                  .setMinLength(8)
                  .setMaxLength(8)
                  .setRequired(true)
              ),
              new ActionRowBuilder<TextInputBuilder>().addComponents(
                new TextInputBuilder()
                  .setCustomId("math")
                  .setLabel("Math answer")
                  .setStyle(TextInputStyle.Short)
                  .setRequired(true)
              ),
              new ActionRowBuilder<TextInputBuilder>().addComponents(
                new TextInputBuilder()
                  .setCustomId("puzzle")
                  .setLabel("Word puzzle answer")
                  .setStyle(TextInputStyle.Short)
                  .setRequired(true)
              )
            );
          await interaction.showModal(modal);
          return;
        }

        if (interaction.customId === "ticket_claim") {
          const member = interaction.member as GuildMember | null;
          if (!member || !isAuthorized(member, 4, PermissionFlagsBits.ManageMessages)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            return;
          }
          await interaction.reply(`Ticket claimed by ${interaction.user}`);
          return;
        }

        if (interaction.customId.startsWith("ticket_close:")) {
          const ownerId = interaction.customId.split(":")[1];
          const member = interaction.member as GuildMember | null;
          if (
            interaction.user.id !== ownerId &&
            (!member || !isAuthorized(member, 4, PermissionFlagsBits.ManageMessages))
          ) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            return;
          }
          await interaction.reply("Closing ticket...");
          setTimeout(() => interaction.channel?.delete().catch(() => null), 1000);
          return;
        }

        if (
          interaction.customId.startsWith("appeal_accept:") ||
          interaction.customId.startsWith("appeal_deny:")
        ) {
          const member = interaction.member as GuildMember | null;
          if (!member || getMemberRank(member) < 4) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            return;
          }
          const [action, idStr] = interaction.customId.split(":");
          const appealId = Number(idStr);
          const status = action === "appeal_accept" ? "accepted" : "denied";
          const entry = getStore().appeals.find((a) => a.appeal_id === appealId);
          if (entry) {
            entry.status = status;
            entry.reviewed_at = new Date().toISOString();
            persistStore();
            const user = await client.users.fetch(entry.user_id).catch(() => null);
            if (user) {
              await user
                .send(`Your appeal (#${appealId}) has been **${status.toUpperCase()}**.`)
                .catch(() => null);
            }
          }
          await interaction.update({ components: [] });
          await interaction.followUp(`Appeal #${appealId} marked **${status.toUpperCase()}**.`);
          return;
        }
      }

      // Modal submit
      if (interaction.isModalSubmit() && interaction.customId.startsWith("verify_modal:")) {
        const cid = interaction.customId.split(":")[1];
        const ch = pendingChallenges.get(cid);
        pendingChallenges.delete(cid);
        if (!ch || Date.now() > ch.expiresAt) {
          await interaction.reply({ content: "Challenge expired.", ephemeral: true });
          return;
        }
        const codeOk =
          interaction.fields.getTextInputValue("code").trim().toUpperCase() === ch.code.toUpperCase();
        const mathOk = interaction.fields.getTextInputValue("math").trim() === ch.mathA;
        const puzzleOk =
          interaction.fields.getTextInputValue("puzzle").trim().toUpperCase() ===
          ch.puzzleA.toUpperCase();

        if (codeOk && mathOk && puzzleOk) {
          verifyAttempts.delete(interaction.user.id);
          const role = interaction.guild?.roles.cache.find((r) => r.name === "Verified");
          if (role && interaction.member instanceof GuildMember) {
            await interaction.member.roles.add(role).catch(() => null);
            const unverified = interaction.guild?.roles.cache.find((r) => r.name === "Unverified");
            if (unverified) await interaction.member.roles.remove(unverified).catch(() => null);
          }
          await interaction.reply({ content: "Verification successful! Welcome.", ephemeral: true });
          await logAction(
            interaction.guild,
            "System",
            `User Verified: ${interaction.user.tag}`,
            undefined,
            Colors.Green
          );
        } else {
          const info = verifyAttempts.get(interaction.user.id) ?? { count: 0, lockedUntil: 0 };
          info.count += 1;
          if (info.count >= VERIFY_MAX_ATTEMPTS) {
            info.lockedUntil = Date.now() + VERIFY_LOCKOUT_SECONDS * 1000;
            info.count = 0;
            verifyAttempts.set(interaction.user.id, info);
            await interaction.reply({
              content: "Too many wrong attempts. Locked out for **10 minutes**.",
              ephemeral: true,
            });
          } else {
            verifyAttempts.set(interaction.user.id, info);
            await interaction.reply({
              content: `Wrong answer. **${VERIFY_MAX_ATTEMPTS - info.count}** attempt(s) remaining.`,
              ephemeral: true,
            });
          }
        }
        return;
      }

      if (!interaction.isChatInputCommand()) return;

      const { commandName, guild } = interaction;
      const member = interaction.member instanceof GuildMember ? interaction.member : null;
      const rank = member ? getMemberRank(member) : getMemberRank(interaction.user);

      if (guild && commandName !== "allserverinfo") {
        recordServerActivity(
          guild.id,
          "command",
          `Ran /${commandName}`,
          (interaction.channel as TextChannel | null)?.name ?? null,
          `/${commandName}`
        );
      }

      switch (commandName) {
        case "ping":
          await interaction.reply(`Pong! ${Math.round(client.ws.ping)}ms`);
          break;
        case "uptime":
          await interaction.reply(`Bot uptime: **${formatUptime(Date.now() - startedAt)}**`);
          break;
        case "botinfo":
          await interaction.reply({
            embeds: [
              new EmbedBuilder()
                .setTitle("Bot Information")
                .setColor(Colors.Green)
                .addFields(
                  { name: "Name", value: client.user?.username ?? "Dino", inline: true },
                  { name: "Servers", value: String(client.guilds.cache.size), inline: true },
                  { name: "Ping", value: `${Math.round(client.ws.ping)}ms`, inline: true },
                  { name: "Uptime", value: formatUptime(Date.now() - startedAt), inline: true }
                ),
            ],
          });
          break;
        case "commands":
          await interaction.reply({ embeds: [buildCommandsEmbed(rank)] });
          break;
        case "support":
          await interaction.reply({
            embeds: [
              new EmbedBuilder()
                .setTitle("Support")
                .setColor(Colors.Blue)
                .addFields({ name: "Developer", value: "Ansh9534" }),
            ],
          });
          break;
        case "ask": {
          const question = interaction.options.getString("question", true);
          await interaction.deferReply();
          const res = await askDino({ prompt: question, mode: "ask" });
          const chunks = splitForDiscord(res.answer);
          await interaction.editReply(chunks[0]);
          for (const extra of chunks.slice(1)) {
            await interaction.followUp(extra);
          }
          break;
        }
        case "afk": {
          const reason = interaction.options.getString("reason") ?? "No reason";
          afkMap.set(interaction.user.id, { reason, timestamp: Date.now() });
          await interaction.reply(`**${interaction.user.username}** is now AFK: **${reason}**`);
          break;
        }
        case "serverinfo": {
          if (!guild) {
            await interaction.reply("Use this in a server.");
            break;
          }
          await interaction.reply({
            embeds: [
              new EmbedBuilder()
                .setTitle(`Server Info: ${guild.name}`)
                .setColor(Colors.Blue)
                .addFields(
                  { name: "Members", value: String(guild.memberCount), inline: true },
                  { name: "Owner", value: `<@${guild.ownerId}>`, inline: true },
                  { name: "Created", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:D>`, inline: true }
                ),
            ],
          });
          break;
        }
        case "userinfo": {
          const target = interaction.options.getUser("member") ?? interaction.user;
          await interaction.reply({
            embeds: [
              new EmbedBuilder()
                .setTitle(`User Info: ${target.tag}`)
                .setColor(Colors.Orange)
                .addFields(
                  { name: "ID", value: target.id, inline: true },
                  { name: "Created", value: `<t:${Math.floor(target.createdTimestamp / 1000)}:D>`, inline: true }
                ),
            ],
          });
          break;
        }
        case "warn": {
          if (!guild || !member || !isAuthorized(member, 2, PermissionFlagsBits.ManageMessages)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          const reason = interaction.options.getString("reason") ?? "No reason";
          const total = addWarning(target.id, reason, member.id);
          saveEvidence({
            guild_id: guild.id,
            user_id: target.id,
            user_tag: target.tag,
            action: "warn",
            reason,
            moderator_id: member.id,
            moderator_tag: member.user.tag,
          });
          await interaction.reply(`${target} warned for **${reason}** (Total: ${total})`);
          break;
        }
        case "warninginfo": {
          const target = interaction.options.getUser("member", true);
          const warns = getStore().warns[target.id] ?? [];
          if (!warns.length) {
            await interaction.reply("No warnings.");
            break;
          }
          await interaction.reply({
            embeds: [
              new EmbedBuilder()
                .setTitle(`Warnings for ${target.tag}`)
                .setColor(Colors.Yellow)
                .setDescription(warns.map((w, i) => `${i + 1}. ${w.reason}`).join("\n").slice(0, 3900)),
            ],
          });
          break;
        }
        case "warningclear": {
          if (rank < 3) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          clearWarnings(target.id);
          await interaction.reply(`Cleared all warnings for ${target}.`);
          break;
        }
        case "strikes": {
          if (!guild || rank < 2) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          const bw = getBadwordStrikes(guild.id, target.id);
          const lv = getLinkViolations(guild.id, target.id);
          await interaction.reply({
            embeds: [
              new EmbedBuilder()
                .setTitle(`Strike Report — ${target.tag}`)
                .setColor(Colors.Blue)
                .addFields(
                  { name: "Bad-Language Strikes", value: `${bw} (resets after 1h)`, inline: true },
                  { name: "Link-Filter Violations", value: `${lv} (persistent)`, inline: true }
                ),
            ],
          });
          break;
        }
        case "slowmode": {
          if (rank < 3 || !interaction.channel || interaction.channel.type !== ChannelType.GuildText) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const seconds = Math.max(0, Math.min(21600, interaction.options.getInteger("seconds", true)));
          await interaction.channel.setRateLimitPerUser(seconds);
          await interaction.reply(`Slowmode set to **${seconds}s**.`);
          break;
        }
        case "nickname": {
          if (!guild || rank < 3) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const user = interaction.options.getUser("member", true);
          const newName = interaction.options.getString("new_name", true);
          const m = await guild.members.fetch(user.id);
          await m.setNickname(newName.slice(0, 32));
          await interaction.reply(`Nickname updated for ${m}.`);
          break;
        }
        case "say": {
          if (!member || rank < 3) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const msg = neutralizeMassMentions(interaction.options.getString("message", true));
          const ch = (interaction.options.getChannel("channel") ?? interaction.channel) as TextChannel;
          await ch.send({ content: msg, allowedMentions: { parse: [] } });
          await interaction.reply({ content: `Sent to ${ch}`, ephemeral: true });
          break;
        }
        case "clear": {
          if (!member || !isAuthorized(member, 4, PermissionFlagsBits.ManageChannels)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const amount = interaction.options.getInteger("amount", true);
          if (amount < 1 || amount > 100 || !interaction.channel || interaction.channel.type !== ChannelType.GuildText) {
            await interaction.reply({ content: "Amount must be 1–100.", ephemeral: true });
            break;
          }
          const deleted = await interaction.channel.bulkDelete(amount, true);
          await interaction.reply(`Deleted **${deleted.size}** messages.`);
          break;
        }
        case "ban": {
          if (!guild || !member || !isAuthorized(member, 4, PermissionFlagsBits.BanMembers)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          const targetMember = await guild.members.fetch(target.id).catch(() => null);
          if (!checkHierarchy(member, targetMember ?? target)) {
            await interaction.reply({ content: "Hierarchy error.", ephemeral: true });
            break;
          }
          const reason = interaction.options.getString("reason") ?? "No reason";
          await guild.members.ban(target.id, { reason });
          saveEvidence({
            guild_id: guild.id,
            user_id: target.id,
            user_tag: target.tag,
            action: "ban",
            reason,
            moderator_id: member.id,
            moderator_tag: member.user.tag,
          });
          await interaction.reply(`${target.tag} has been banned.`);
          break;
        }
        case "tempban": {
          if (!guild || !member || !isAuthorized(member, 4, PermissionFlagsBits.BanMembers)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          const dur = parseDuration(interaction.options.getString("duration", true));
          const reason = interaction.options.getString("reason") ?? "No reason";
          await guild.members.ban(target.id, { reason: `Tempban (${dur.label}): ${reason}` });
          getStore().scheduled_tasks.push({
            type: "unban",
            user_id: target.id,
            guild_id: guild.id,
            run_at: Date.now() / 1000 + dur.seconds,
          });
          persistStore();
          saveEvidence({
            guild_id: guild.id,
            user_id: target.id,
            user_tag: target.tag,
            action: "tempban",
            reason,
            duration: dur.label,
            moderator_id: member.id,
            moderator_tag: member.user.tag,
          });
          await interaction.reply(`**${target.tag}** temp-banned for **${dur.label}**.`);
          break;
        }
        case "unban": {
          if (!guild || !member || !isAuthorized(member, 4, PermissionFlagsBits.BanMembers)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const uid = interaction.options.getString("user_id", true).trim();
          await guild.members.unban(uid);
          await interaction.reply(`Unbanned \`${uid}\`.`);
          break;
        }
        case "kick": {
          if (!guild || !member || !isAuthorized(member, 4, PermissionFlagsBits.KickMembers)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          const tm = await guild.members.fetch(target.id);
          if (!checkHierarchy(member, tm)) {
            await interaction.reply({ content: "Hierarchy error.", ephemeral: true });
            break;
          }
          const reason = interaction.options.getString("reason") ?? "No reason";
          await tm.kick(reason);
          saveEvidence({
            guild_id: guild.id,
            user_id: target.id,
            user_tag: target.tag,
            action: "kick",
            reason,
            moderator_id: member.id,
            moderator_tag: member.user.tag,
          });
          await interaction.reply(`${target.tag} kicked.`);
          break;
        }
        case "mute": {
          if (!guild || !member || !isAuthorized(member, 4, PermissionFlagsBits.ModerateMembers)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          const tm = await guild.members.fetch(target.id);
          const dur = parseDuration(interaction.options.getString("duration") ?? "10m");
          await tm.timeout(dur.seconds * 1000);
          getStore().scheduled_tasks.push({
            type: "unmute",
            user_id: tm.id,
            guild_id: guild.id,
            run_at: Date.now() / 1000 + dur.seconds,
          });
          persistStore();
          saveEvidence({
            guild_id: guild.id,
            user_id: target.id,
            user_tag: target.tag,
            action: "mute",
            reason: "Timeout",
            duration: dur.label,
            moderator_id: member.id,
            moderator_tag: member.user.tag,
          });
          await interaction.reply(`${target.tag} muted for **${dur.label}**.`);
          break;
        }
        case "unmute": {
          if (!guild || !member || !isAuthorized(member, 4, PermissionFlagsBits.ModerateMembers)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const tm = await guild.members.fetch(interaction.options.getUser("member", true).id);
          await tm.timeout(null);
          await interaction.reply(`${tm} unmuted.`);
          break;
        }
        case "lock":
        case "unlock": {
          if (!guild || !member || !isAuthorized(member, 4, PermissionFlagsBits.ManageChannels)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const ch = (interaction.options.getChannel("channel") ?? interaction.channel) as TextChannel;
          await ch.permissionOverwrites.edit(guild.roles.everyone, {
            SendMessages: commandName === "lock" ? false : true,
          });
          await interaction.reply(`${commandName === "lock" ? "Locked" : "Unlocked"} ${ch}.`);
          break;
        }
        case "announce": {
          if (!guild || !member || !isAuthorized(member, 4, PermissionFlagsBits.ManageChannels)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const msg = neutralizeMassMentions(interaction.options.getString("message", true));
          const ch = guild.channels.cache.find((c) => c.name === "announcements" && c.isTextBased());
          if (!ch) {
            await interaction.reply({ content: "No #announcements channel found.", ephemeral: true });
            break;
          }
          await (ch as TextChannel).send({
            embeds: [
              new EmbedBuilder()
                .setTitle("Announcement")
                .setColor(Colors.Gold)
                .setDescription(msg)
                .setFooter({ text: `By ${interaction.user.username}` }),
            ],
          });
          await interaction.reply("Announcement sent!");
          break;
        }
        case "ticket": {
          if (!guild) break;
          const action = interaction.options.getString("action", true);
          if (action === "open") {
            const reason = interaction.options.getString("reason") ?? "General Support";
            const res = await openTicketChannel(guild, interaction.user, reason);
            await interaction.reply(res.message);
          } else {
            if (
              interaction.channel &&
              "name" in interaction.channel &&
              String(interaction.channel.name).includes("ticket-")
            ) {
              await interaction.reply("Closing ticket...");
              setTimeout(() => interaction.channel?.delete().catch(() => null), 1000);
            } else {
              await interaction.reply({ content: "Not a ticket channel.", ephemeral: true });
            }
          }
          break;
        }
        case "appeal": {
          if (!guild) break;
          const explanation = interaction.options.getString("explanation", true);
          const appealId = Date.now();
          getStore().appeals.push({
            appeal_id: appealId,
            guild_id: guild.id,
            user_id: interaction.user.id,
            username: interaction.user.username,
            explanation,
            date: new Date().toISOString(),
            status: "pending",
          });
          persistStore();
          const chId = getGuildSettings(guild.id).appeal_channel_id;
          const ch = chId ? guild.channels.cache.get(chId) : null;
          if (ch && ch.isTextBased()) {
            const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder()
                .setCustomId(`appeal_accept:${appealId}`)
                .setLabel("Accept")
                .setStyle(ButtonStyle.Success),
              new ButtonBuilder()
                .setCustomId(`appeal_deny:${appealId}`)
                .setLabel("Deny")
                .setStyle(ButtonStyle.Danger)
            );
            await (ch as TextChannel).send({
              embeds: [
                new EmbedBuilder()
                  .setTitle("New Appeal")
                  .setColor(Colors.Blue)
                  .addFields(
                    { name: "User", value: `${interaction.user} (${interaction.user.username})` },
                    { name: "Explanation", value: explanation.slice(0, 1024) },
                    { name: "Appeal ID", value: String(appealId) }
                  ),
              ],
              components: [row],
            });
          }
          await interaction.reply(`Appeal submitted. ID: \`${appealId}\``);
          break;
        }
        case "appealstatus": {
          const aid = interaction.options.getInteger("appeal_id", true);
          const found = getStore().appeals.find(
            (a) => a.appeal_id === aid && a.user_id === interaction.user.id
          );
          await interaction.reply(
            found ? `Appeal #${aid}: **${found.status.toUpperCase()}**` : "Appeal not found."
          );
          break;
        }
        case "setup-verify": {
          if (rank < 6 || !interaction.channel || interaction.channel.type !== ChannelType.GuildText) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId("verify_button_unique")
              .setLabel("Verify Me")
              .setStyle(ButtonStyle.Success)
          );
          await interaction.channel.send({
            embeds: [
              new EmbedBuilder()
                .setTitle("Server Verification")
                .setColor(Colors.Blue)
                .setDescription("Click **Verify Me** below to complete the 3-step challenge."),
            ],
            components: [row],
          });
          await interaction.reply({ content: "Verification message sent!", ephemeral: true });
          break;
        }
        case "mod-logs-channel": {
          if (!guild || !member || !isAuthorized(member, 6, PermissionFlagsBits.Administrator)) {
            await interaction.reply({ content: "Owner/Admin only.", ephemeral: true });
            break;
          }
          const ch = interaction.options.getChannel("channel", true);
          setGuildSettings(guild.id, { mod_logs_channel_id: ch.id });
          await interaction.reply(`Mod logs enabled in <#${ch.id}>.`);
          break;
        }
        case "appeal-channel": {
          if (!guild || !member || !isAuthorized(member, 6, PermissionFlagsBits.Administrator)) {
            await interaction.reply({ content: "Owner/Admin only.", ephemeral: true });
            break;
          }
          const ch = interaction.options.getChannel("channel", true);
          setGuildSettings(guild.id, { appeal_channel_id: ch.id });
          await interaction.reply(`Appeal channel set to <#${ch.id}>.`);
          break;
        }
        case "blacklist": {
          if (rank < 4) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          const reason = interaction.options.getString("reason") ?? "No reason";
          addBlacklist({
            id: target.id,
            tag: target.tag,
            reason,
            date: new Date().toISOString(),
            by: interaction.user.id,
          });
          await interaction.reply(`**${target.tag}** blacklisted.`);
          break;
        }
        case "unblacklist": {
          if (rank < 4) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          const removed = removeBlacklist(target.id);
          await interaction.reply(removed ? `**${target.tag}** unblacklisted.` : "Not blacklisted.");
          break;
        }
        case "blacklistinfo": {
          if (rank < 4) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const list = getStore().blacklist;
          await interaction.reply(
            list.length
              ? list.slice(0, 20).map((b) => `- ${b.tag} (${b.id})`).join("\n")
              : "No blacklisted users."
          );
          break;
        }
        case "whitelist":
        case "promote":
        case "demote": {
          if (rank < 6) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          if ((commandName === "promote" || commandName === "demote") && getStore().ranklocks[target.id]) {
            await interaction.reply({ content: `**${target.tag}**'s rank is locked.`, ephemeral: true });
            break;
          }
          const rankName = interaction.options.getString("rank_name", true);
          const parsed = getRankFromName(rankName);
          if (!parsed) {
            await interaction.reply({ content: "Invalid rank.", ephemeral: true });
            break;
          }
          setWhitelist({ id: target.id, rank: parsed.value, roleName: parsed.name, tag: target.tag });
          await interaction.reply(`**${target.tag}** set to **${parsed.name}**.`);
          break;
        }
        case "unwhitelist": {
          if (rank < 6) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          const ok = removeWhitelist(target.id);
          await interaction.reply(ok ? `${target.tag} removed from whitelist.` : "Not whitelisted.");
          break;
        }
        case "whitelistinfo": {
          if (rank < 6) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const list = getStore().whitelist;
          await interaction.reply(
            list.length
              ? list.slice(0, 20).map((w) => `- <@${w.id}>: ${w.roleName}`).join("\n")
              : "No whitelisted users."
          );
          break;
        }
        case "unwhitelistinfo": {
          if (!guild || rank < 6) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const whitelisted = new Set(getStore().whitelist.map((w) => String(w.id)));
          const nonWl = guild.members.cache
            .filter((m) => !m.user.bot && !whitelisted.has(m.id))
            .map((m) => `- ${m.user.tag} (${m.id})`)
            .slice(0, 20);
          await interaction.reply(
            nonWl.length ? nonWl.join("\n") : "All cached members are whitelisted."
          );
          break;
        }
        case "ranklock": {
          if (rank < 6) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          const store = getStore();
          store.ranklocks[target.id] = !store.ranklocks[target.id];
          persistStore();
          await interaction.reply(
            `Rank lock for **${target.tag}** is now **${store.ranklocks[target.id] ? "LOCKED" : "UNLOCKED"}**.`
          );
          break;
        }
        case "suspend": {
          if (rank < 6) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          const duration = interaction.options.getString("duration", true);
          const reason = interaction.options.getString("reason") ?? "No reason";
          getStore().suspensions.push({
            user_id: target.id,
            user_tag: target.tag,
            duration,
            reason,
            by: interaction.user.id,
            date: new Date().toISOString(),
          });
          persistStore();
          await interaction.reply(`**${target.tag}** suspended for **${duration}**.`);
          break;
        }
        case "addrole":
        case "removerole":
        case "temprole": {
          if (!guild || !member || rank < (commandName === "temprole" ? 3 : 4)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const target = interaction.options.getUser("member", true);
          const roleName = interaction.options.getString("role_name", true);
          const role = findRoleByName(guild, roleName);
          if (!role) {
            await interaction.reply({ content: "Role not found.", ephemeral: true });
            break;
          }
          const tm = await guild.members.fetch(target.id);
          if (commandName === "removerole") {
            await tm.roles.remove(role);
            await interaction.reply(`Removed **${role.name}** from ${tm}.`);
          } else {
            await tm.roles.add(role);
            if (commandName === "temprole") {
              const dur = parseDuration(interaction.options.getString("duration", true));
              getStore().scheduled_tasks.push({
                type: "remove_role",
                user_id: tm.id,
                guild_id: guild.id,
                role_id: role.id,
                run_at: Date.now() / 1000 + dur.seconds,
              });
              persistStore();
              await interaction.reply(`Added **${role.name}** to ${tm} for **${dur.label}**.`);
            } else {
              await interaction.reply(`Added **${role.name}** to ${tm}.`);
            }
          }
          break;
        }
        case "nolinks": {
          if (!guild || !member || !isAuthorized(member, 4, PermissionFlagsBits.ManageChannels)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const sub = interaction.options.getSubcommand();
          const store = getStore();
          if (!store.link_channels[guild.id]) store.link_channels[guild.id] = [];
          if (sub === "add") {
            const ch = interaction.options.getChannel("channel", true);
            if (!store.link_channels[guild.id].includes(ch.id)) {
              store.link_channels[guild.id].push(ch.id);
              persistStore();
            }
            await interaction.reply(`Links blocked in <#${ch.id}>.`);
          } else if (sub === "remove") {
            const ch = interaction.options.getChannel("channel", true);
            store.link_channels[guild.id] = store.link_channels[guild.id].filter((id) => id !== ch.id);
            persistStore();
            await interaction.reply(`Links allowed again in <#${ch.id}>.`);
          } else if (sub === "list") {
            const ids = store.link_channels[guild.id];
            await interaction.reply(
              ids.length ? ids.map((id) => `<#${id}>`).join("\n") : "No restricted channels."
            );
          } else if (sub === "reset") {
            const u = interaction.options.getUser("member", true);
            resetLinkViolations(guild.id, u.id);
            await interaction.reply(`Reset link violations for ${u}.`);
          }
          break;
        }
        case "reload": {
          if (rank < 7 || !client.user) {
            await interaction.reply({ content: "Only Founders can reload.", ephemeral: true });
            break;
          }
          const commands = buildSlashCommands();
          const rest = new REST({ version: "10" }).setToken(token);
          await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
          syncedCommandsCount = commands.length;
          await interaction.reply(`Resynced ${syncedCommandsCount} command(s).`);
          break;
        }
        case "allserverinfo": {
          if (!FOUNDERS.includes(interaction.user.id)) {
            await interaction.reply({ content: "No permission.", ephemeral: true });
            break;
          }
          const lines = client.guilds.cache.map(
            (g) => `**${g.name}** (\`${g.id}\`) — ${g.memberCount} members`
          );
          await interaction.reply({
            embeds: [
              new EmbedBuilder()
                .setTitle("Dino Server Inventory")
                .setColor(Colors.Blurple)
                .setDescription(lines.join("\n").slice(0, 3900) || "No servers."),
            ],
            ephemeral: true,
          });
          break;
        }
        default:
          await interaction.reply({ content: `Command /${commandName} handled.`, ephemeral: true });
      }

      if (guild) {
        addAuditLog({
          guild: guild.name,
          guild_id: guild.id,
          user: interaction.user.username,
          user_id: interaction.user.id,
          command: commandName,
          args: "",
          result: "success",
          channel: (interaction.channel as TextChannel | null)?.name ?? null,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Command failed";
      if (interaction.isRepliable()) {
        if (interaction.deferred || interaction.replied) {
          await interaction.followUp({ content: `Error: ${msg.slice(0, 200)}`, ephemeral: true }).catch(() => null);
        } else {
          await interaction.reply({ content: `Error: ${msg.slice(0, 200)}`, ephemeral: true }).catch(() => null);
        }
      }
    }
  });

  try {
    await client.login(token);
    return true;
  } catch (err) {
    console.error("[Bot] Login failed:", err instanceof Error ? err.message : err);
    return false;
  }
}
