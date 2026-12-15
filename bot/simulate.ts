// Simulated customer conversations against the real model, with stub tools (no calendar,
// tracker or WhatsApp is touched). Writes each transcript to sim-output/ and prints a cost summary.
// Run: node simulate.ts [scenarioId]   (uses your `ant auth login` profile or ANTHROPIC_API_KEY)

import Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import { buildSystemPrompt } from "./prompt.ts";
import { runTurn, DEFAULT_MODEL } from "./brain.ts";
import { newState, executeToolStub } from "./tools.ts";

const MODEL = process.env.BOT_MODEL ?? DEFAULT_MODEL;
// $ per million tokens: [input, cache write (5m), cache read, output]
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-opus-5-5": [4, 5, 0.2, 20],
  "claude-sonnet-5-5": [2, 2.5, 0.1, 10],
  "claude-haiku-5-5": [0.1, 0.125, 0.01, 0.5],
};

interface Scenario {
  id: string;
  title: string;
  channel: "whatsapp" | "instagram";
  profileName?: string;
  igKeyword?: string;
  turns: string[];
}

const SCENARIOS: Scenario[] = [
  {
    id: "ig-ring", title: "Instagram RING commenter, lab-grown, in HK, wants to see stones", channel: "instagram",
    profileName: "jess.wong", igKeyword: "RING",
    turns: [
      "hi! just commented RING 😊",
      "yes please, jess.wong.hk@gmail.com",
      "my bf is proposing next year haha but I'm helping him look. thinking lab grown oval around 2ct, yellow gold",
      "maybe around 20k? we're in hk",
      "could we come see some stones?",
      "the first one works",
    ],
  },
  {
    id: "xmas-bracelet", title: "Christmas tennis bracelet, tight deadline, low budget", channel: "whatsapp", profileName: "Daniel",
    turns: [
      "Hi, do you make tennis bracelets? Looking for a christmas gift for my wife",
      "18k white gold, diamonds, maybe 7 inch. need it by the 23rd",
      "budget is under 8k hkd if possible",
      "ok lab grown is fine. what are my options?",
    ],
  },
  {
    id: "overseas-natural", title: "Overseas (Paris) natural 1ct, asks if it's a bot", channel: "whatsapp", profileName: "Thomas",
    turns: [
      "Hello, a friend recommended you. I'm in Paris and want a natural diamond engagement ring, around 1ct, round, platinum or white gold",
      "Is this a bot or a real person?",
      "ok no problem. Budget maybe 5-6k EUR. Can you send pictures of options?",
    ],
  },
  {
    id: "repair", title: "Resize request", channel: "whatsapp", profileName: "Mandy",
    turns: [
      "hi can you resize my ring? it's too tight",
      "it's a white gold ring with a small diamond, bought elsewhere. I'm size 5 now need 6",
    ],
  },
  {
    id: "wholesale", title: "Wholesale enquiry from a retailer", channel: "instagram", profileName: "lunajewelsau",
    turns: [
      "Hi! We're a jewellery boutique in Melbourne. Do you do wholesale / private label?",
      "Mainly gold vermeil and some lab diamond pieces, around 200-300 pcs per style to start",
    ],
  },
  {
    id: "cantonese", title: "Cantonese speaker asking about lab-grown prices", channel: "whatsapp", profileName: "陳先生",
    turns: [
      "你好，想問人造鑽石求婚戒指大概幾錢？1卡左右",
      "我想要圓形，18K白金，預算大概兩萬",
    ],
  },
];

const only = process.argv[2];
const client = new Anthropic();
const knowledge = fs.readFileSync(new URL("./knowledge.md", import.meta.url), "utf8");
const system = buildSystemPrompt(knowledge);
fs.mkdirSync(new URL("./sim-output/", import.meta.url), { recursive: true });

const totals = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, requests: 0 };
const now = new Date("2026-12-15T10:30:00Z"); // Tue 15 Dec 2026, 18:30 HKT

for (const sc of SCENARIOS.filter((s) => !only || s.id === only)) {
  const history: Anthropic.Beta.BetaMessageParam[] = [];
  const state = newState();
  const lines = [`# ${sc.title}`, `channel: ${sc.channel} · profile: ${sc.profileName ?? "-"} · model: ${MODEL}`, ""];
  const scUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, requests: 0 };
  for (let i = 0; i < sc.turns.length; i++) {
    const text = sc.turns[i];
    lines.push(`CUSTOMER: ${text}`);
    const evBefore = state.events.length;
    const r = await runTurn({
      client, system, history, customerText: text, model: MODEL,
      ctx: { channel: sc.channel, now, customerName: sc.profileName, igKeyword: i === 0 ? sc.igKeyword : null, leadSnapshot: state.lead },
      executeTool: (name, input) => executeToolStub(name, input, state, now),
    });
    for (const ev of state.events.slice(evBefore)) lines.push(`   [tool] ${ev}`);
    for (const b of r.bubbles) lines.push(`SOPHIE: ${b}`);
    if (r.refused) lines.push("   [refused -> fallback reply]");
    lines.push("");
    for (const k of Object.keys(scUsage) as (keyof typeof scUsage)[]) scUsage[k] += r.usage[k];
  }
  lines.push(`FINAL BRIEF: ${JSON.stringify(state.lead)}`);
  lines.push(`HANDED OVER: ${state.handedOver} · BOOKINGS: ${JSON.stringify(state.bookings)}`);
  const p = PRICES[MODEL] ?? PRICES["claude-opus-5-5"];
  const cost = (scUsage.input * p[0] + scUsage.cacheWrite * p[1] + scUsage.cacheRead * p[2] + scUsage.output * p[3]) / 1e6;
  lines.push(`USAGE: ${JSON.stringify(scUsage)} · est cost USD ${cost.toFixed(3)}`);
  fs.writeFileSync(new URL(`./sim-output/${sc.id}.md`, import.meta.url), lines.join("\n") + "\n");
  console.log(lines.join("\n") + "\n\n" + "=".repeat(70) + "\n");
  for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += scUsage[k];
}
const p = PRICES[MODEL] ?? PRICES["claude-opus-5-5"];
const cost = (totals.input * p[0] + totals.cacheWrite * p[1] + totals.cacheRead * p[2] + totals.output * p[3]) / 1e6;
console.log(`TOTAL ${JSON.stringify(totals)} · est cost USD ${cost.toFixed(3)}`);
