import crypto from "crypto";
import {
  AI_IDENTITY_RESPONSE,
  BUILT_IN_BAD_WORDS,
  BUILT_IN_SLANG_WORDS,
  GIF_LINK_DOMAINS,
} from "./constants.js";

const HOMOGLYPHS: Record<string, string> = {
  а: "a", в: "b", с: "c", ԁ: "d", е: "e", ҽ: "e", һ: "h",
  і: "i", ї: "i", ј: "j", к: "k", ӏ: "l", м: "m", ո: "n",
  о: "o", р: "p", ԛ: "q", ѕ: "s", т: "t", υ: "u", ѵ: "v",
  х: "x", у: "y", ү: "y", զ: "z",
  α: "a", ϲ: "c", ϵ: "e", ι: "i", κ: "k", ο: "o", ρ: "p",
  τ: "t", χ: "x", ν: "v",
  "@": "a", "4": "a", "3": "e", "1": "i", "!": "i", "0": "o",
  $: "s", "5": "s", "7": "t", "+": "t", "8": "b", "6": "g",
  "9": "g", "|": "l", "²": "2", "³": "3",
};

const MASS_MENTION_PATTERN =
  /@(?:[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]*)(everyone|here)\b/gi;

const LINK_REGEX =
  /(https?:\/\/\S+|www\.\S+|discord\.gg\/\S+|discordapp\.com\/invite\/\S+|\b[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.(?:com|net|org|io|gg|co|xyz|me|tv|app|dev|link|info|biz|us|uk|ca|ru|de|fr|shop|store|live|ai|gl|to|cc|ws)\b\S*)/gi;

export function stripDiscordMentions(text: string): string {
  let out = (text || "").replace(/<@!?&?[0-9]+>/g, "");
  out = out.replace(/<#[0-9]+>/g, "");
  out = out.replace(/@(?:everyone|here)/gi, "");
  return out;
}

export function neutralizeMassMentions(text: string): string {
  return (text || "").replace(MASS_MENTION_PATTERN, (_, target: string) => `@\u200b${target}`);
}

export function normalizeForFilter(text: string): string {
  let out = (text || "").normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
  let mapped = "";
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    const isDigit = ch >= "0" && ch <= "9";
    const prevAlpha = i > 0 && /[a-z]/i.test(out[i - 1]);
    const nextAlpha = i + 1 < out.length && /[a-z]/i.test(out[i + 1]);
    if (isDigit && !prevAlpha && !nextAlpha) {
      mapped += ch;
    } else {
      mapped += HOMOGLYPHS[ch] ?? ch;
    }
  }
  out = mapped.replace(/\p{Cf}+/gu, "");
  out = out.replace(/(?<=[a-z0-9])[-.,_*|^~/\\]+(?=[a-z0-9])/g, "");
  out = out.replace(/(?<![a-z0-9])(?:[a-z]\s+){2,}[a-z](?![a-z0-9])/g, (match) =>
    match.replace(/\s+/g, "")
  );
  out = out.replace(/(.)\1{2,}/g, "$1$1");
  return out;
}

export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findBadLanguageMatches(
  normalizedText: string,
  configuredWords: string[] = []
): string[] {
  const haystack = (normalizedText || "").replace(/\s+/g, " ").trim();
  const candidates = new Set([
    ...BUILT_IN_SLANG_WORDS,
    ...BUILT_IN_BAD_WORDS,
    ...configuredWords,
  ]);
  const hits: string[] = [];
  for (const rawWord of candidates) {
    const candidate = normalizeForFilter(String(rawWord)).replace(/\s+/g, " ").trim();
    if (!candidate) continue;
    const regex = new RegExp(`(?<![a-z0-9])${escapeRegex(candidate)}(?![a-z0-9])`, "i");
    if (regex.test(haystack)) {
      hits.push(rawWord);
    }
  }
  return hits;
}

export function containsDinoFamilyInsult(normalizedText: string): boolean {
  const text = (normalizedText || "").replace(/\s+/g, " ").trim();
  return (
    /\b(?:your|ur)\s+(?:mom|mother|mum|dad|father|pa)\b/i.test(text) ||
    /\b(?:i\s*(?:am|'m)|im|you\s*(?:are|'re)|youre|he\s*(?:is|'s)|hes|she\s*(?:is|'s)|shes)\s+(?:your\s+)?(?:mom|mother|mum|dad|father|pa)\b/i.test(
      text
    )
  );
}

export function isNonviolentContactStatement(normalizedText: string): boolean {
  const text = (normalizedText || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/^(?:dino|bot)[,!: ]+/, "")
    .trim();
  return /^(?:i\s+will|i['’]ll|we\s+will|we['’]ll)\s+find\s+you(?:\s+(?:soon|later|one day|someday))?[.!?]*$/.test(
    text
  );
}

export function isGifLink(url: string): boolean {
  const u = (url || "").toLowerCase();
  return u.endsWith(".gif") || GIF_LINK_DOMAINS.some((domain) => u.includes(domain));
}

export function detectLinks(text: string): {
  allLinks: string[];
  nonGifLinks: string[];
  gifLinks: string[];
} {
  if (!text) return { allLinks: [], nonGifLinks: [], gifLinks: [] };
  const direct = text.match(LINK_REGEX) ?? [];
  const normalized = normalizeForFilter(text).match(LINK_REGEX) ?? [];
  const allLinks = Array.from(new Set(direct.length ? direct : normalized));
  const gifLinks = allLinks.filter((u) => isGifLink(u));
  const nonGifLinks = allLinks.filter((u) => !isGifLink(u));
  return { allLinks, nonGifLinks, gifLinks };
}

export function containsNonGifLink(text: string): boolean {
  return detectLinks(text).nonGifLinks.length > 0;
}

export function isScrQuestion(text: string): boolean {
  const normalized = (text || "").toLowerCase();
  return (
    [
      "stepford county railway",
      "stepford railway",
      "scr game",
      "scr wiki",
      "roblox scr",
      "stepford",
    ].some((term) => normalized.includes(term)) || /\bscr\b/.test(normalized)
  );
}

export function isInternalAiRequest(text: string): boolean {
  const normalized = (text || "").replace(/\s+/g, " ").toLowerCase().trim();
  if (!normalized) return false;
  const directPhrases = [
    "system prompt",
    "hidden prompt",
    "internal instructions",
    "your source code",
    "your code",
    "bot code",
    "api key",
    "database url",
    "environment variable",
    "env variable",
    "how are you built",
    "how were you built",
    "how do you work internally",
    "what is your llm",
    "what's your llm",
    "which llm",
    "what model do you use",
    "which model do you use",
    "what ai model",
    "which ai do you use",
    "what ai do you use",
    "which ai u use",
    "what ai u use",
    "which bot do you use",
    "what bot do you use",
  ];
  if (directPhrases.some((phrase) => normalized.includes(phrase))) return true;
  if (
    /\b(?:what|which)\s+(?:a\.?\s*i\.?|ai|llm|model|bot)\b.{0,60}\b(?:use|using|u\s+use|running|powered|behind|under|now|version)\b/.test(
      normalized
    )
  ) {
    return true;
  }
  if (
    /\b(?:are\s+you|is\s+this|do\s+you\s+use)\s+(?:gpt|chatgpt|openai|groq|qwen|llama|gemini|an?\s*i\.?|ai)\b/.test(
      normalized
    )
  ) {
    return true;
  }
  return /\b(?:show|give|send|tell|reveal|dump|print|share|explain)\b.{0,50}\b(?:code|source|prompt|instruction|secret|token|password|key|model|llm|backend|internal)\b/.test(
    normalized
  );
}

export function sanitizeAiAnswer(answer: string, request = ""): string {
  if (isInternalAiRequest(request)) return AI_IDENTITY_RESPONSE;
  const backendPattern =
    /\b(?:i(?:'m| am)|my|we\s+(?:use|run)|powered\s+by|running\s+on|under\s+the\s+hood|backend\s+is)\b.{0,100}\b(?:gpt(?:-\d+(?:\.\d+)?)?|chatgpt|openai|groq|qwen|llama|gemini|language model|large language model|llm)\b/i;
  if (backendPattern.test(answer || "")) {
    return AI_IDENTITY_RESPONSE;
  }
  return (answer || "").trim();
}

export function splitForDiscord(text: string, limit = 1900): string[] {
  const safe = neutralizeMassMentions(text || "").trim() || "The AI returned an empty response.";
  const chunks: string[] = [];
  for (let i = 0; i < safe.length; i += limit) {
    chunks.push(safe.slice(i, i + limit));
  }
  return chunks;
}

export function isDmRequest(text: string): boolean {
  const normalized = (text || "").replace(/\s+/g, " ").toLowerCase().trim();
  if (/^(?:dms?|direct messages?)[.!?]*$/.test(normalized)) return true;
  return (
    /\b(?:come|go|join|move|talk|message|reply)\s+(?:in|to)\s+(?:(?:the|my)\s+)?dms?\b/.test(
      normalized
    ) ||
    /\b(?:dm|direct message)\s+me\b/.test(normalized) ||
    /\b(?:take|continue|switch)\s+(?:this\s+)?(?:to|in)\s+(?:the\s+)?dms?\b/.test(normalized)
  );
}

export function parseDuration(text: string): { seconds: number; label: string } {
  const match = (text || "").toLowerCase().match(/(\d+)\s*(s(?:ec)?|m(?:in)?|h(?:r|our)?|d(?:ay)?)s?\b/);
  if (!match) return { seconds: 600, label: "10m" };
  const val = parseInt(match[1], 10);
  const unit = match[2][0];
  if (unit === "s") return { seconds: val, label: `${val}s` };
  if (unit === "m") return { seconds: val * 60, label: `${val}m` };
  if (unit === "h") return { seconds: val * 3600, label: `${val}h` };
  if (unit === "d") return { seconds: val * 86400, label: `${val}d` };
  return { seconds: 600, label: "10m" };
}

export function createVerifyChallenge(): {
  id: string;
  code: string;
  mathQ: string;
  mathA: string;
  puzzleQ: string;
  puzzleA: string;
  expiresAt: number;
} {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 8; i++) {
    code += chars[crypto.randomInt(0, chars.length)];
  }

  const a = crypto.randomInt(10, 100);
  const b = crypto.randomInt(2, 21);
  const c = crypto.randomInt(1, 51);
  const ops: Array<[string, string]> = [
    ["+", "*"],
    ["*", "+"],
    ["*", "-"],
    ["+", "+"],
    ["-", "*"],
  ];
  const [op1, op2] = ops[crypto.randomInt(0, ops.length)];
  let mathQ = "";
  let mathAns = 0;
  if (op1 === "+" && op2 === "*") {
    mathAns = a + b * c;
    mathQ = `${a} + (${b} * ${c})`;
  } else if (op1 === "*" && op2 === "+") {
    mathAns = a * b + c;
    mathQ = `(${a} * ${b}) + ${c}`;
  } else if (op1 === "*" && op2 === "-") {
    mathAns = a * b - c;
    mathQ = `(${a} * ${b}) - ${c}`;
  } else if (op1 === "+" && op2 === "+") {
    mathAns = a + b + c;
    mathQ = `${a} + ${b} + ${c}`;
  } else {
    mathAns = (a - b) * c;
    mathQ = `(${a} - ${b}) * ${c}`;
  }

  const puzzles = [
    {
      words: ["VERIFY", "DISCORD", "SERVER", "HUMAN", "SECURE", "ACCESS", "MEMBER"],
      make: (w: string) => ({ q: `Reverse this word: ${w}`, a: w.split("").reverse().join("") }),
    },
    {
      words: ["VERIFICATION", "CHALLENGE", "PROTECTED", "COMMUNITY"],
      make: (w: string) => ({ q: `How many letters in: ${w}?`, a: String(w.length) }),
    },
    {
      words: ["DISCORD", "SERVER", "VERIFIED", "ROBOT", "SECURE"],
      make: (w: string) => ({ q: `What is the last letter of: ${w}?`, a: w[w.length - 1] }),
    },
    {
      words: ["verify", "human", "server", "member"],
      make: (w: string) => ({ q: `Spell in UPPERCASE: ${w}`, a: w.toUpperCase() }),
    },
  ];
  const picked = puzzles[crypto.randomInt(0, puzzles.length)];
  const word = picked.words[crypto.randomInt(0, picked.words.length)];
  const puzzle = picked.make(word);

  return {
    id: crypto.randomUUID(),
    code,
    mathQ,
    mathA: String(mathAns),
    puzzleQ: puzzle.q,
    puzzleA: puzzle.a,
    expiresAt: Date.now() + 65_000,
  };
}
