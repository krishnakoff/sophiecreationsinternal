// One customer turn: append the customer's message, let Claude reply (calling tools as needed),
// return the reply as chat bubbles. Runtime-neutral (works in Node and in a Supabase/Deno function):
// the Anthropic client and the tool executor are injected.
//
// History is append-only and stored exactly as returned (thinking blocks included), which keeps
// the prompt cache warm and satisfies the model's history checks.

import Anthropic from "@anthropic-ai/sdk";
import { TOOLS } from "./tools.ts";

export const DEFAULT_MODEL = "claude-opus-5-5"; // Krishna's call: opus (default) / sonnet / haiku

export interface TurnContext {
  channel: "whatsapp" | "instagram";
  now: Date;
  customerName?: string | null; // from the WhatsApp/IG profile, if any
  igKeyword?: string | null; // set on the first turn of an Instagram comment-keyword conversation
  leadSnapshot?: Record<string, unknown>; // current saved brief
}

export interface TurnResult {
  bubbles: string[];
  refused: boolean;
  usage: { input: number; cacheRead: number; cacheWrite: number; output: number; requests: number };
}

export type ToolExecutor = (name: string, input: Record<string, unknown>) => Promise<string>;

function hktString(d: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Hong_Kong", weekday: "long", year: "numeric", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(d) + " HKT";
}

function contextNote(ctx: TurnContext): string {
  const parts = [`Current time: ${hktString(ctx.now)}.`, `Channel: ${ctx.channel}.`];
  if (ctx.customerName) parts.push(`Customer's profile name: ${ctx.customerName}.`);
  if (ctx.igKeyword) parts.push(`This conversation started from an Instagram comment with the keyword "${ctx.igKeyword}".`);
  if (ctx.leadSnapshot && Object.keys(ctx.leadSnapshot).length) parts.push(`Brief saved so far: ${JSON.stringify(ctx.leadSnapshot)}.`);
  return parts.join(" ");
}

export async function runTurn(opts: {
  client: Anthropic;
  system: string;
  history: Anthropic.Beta.BetaMessageParam[]; // mutated: new messages are appended
  customerText: string;
  ctx: TurnContext;
  executeTool: ToolExecutor;
  model?: string;
}): Promise<TurnResult> {
  const { client, system, history, ctx, executeTool } = opts;
  const model = opts.model ?? DEFAULT_MODEL;
  const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, requests: 0 };

  history.push({ role: "user", content: opts.customerText });
  // Operator context for this turn (time, channel, saved brief) - a mid-conversation system
  // message, so the cached system prompt and history prefix stay byte-identical.
  history.push({ role: "system" as never, content: contextNote(ctx) } as never);

  const texts: string[] = [];
  for (let step = 0; step < 6; step++) {
    const response = await client.beta.messages.create({
      model,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low" },
      cache_control: { type: "ephemeral" }, // auto-cache the growing conversation
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      tools: TOOLS,
      messages: history,
    });
    usage.requests++;
    usage.input += response.usage.input_tokens;
    usage.cacheRead += response.usage.cache_read_input_tokens ?? 0;
    usage.cacheWrite += response.usage.cache_creation_input_tokens ?? 0;
    usage.output += response.usage.output_tokens;

    if (response.stop_reason === "refusal") {
      return {
        bubbles: ["Thanks for your message! Someone from our team will get back to you shortly."],
        refused: true,
        usage,
      };
    }

    history.push({ role: "assistant", content: response.content });
    const stepText = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text.trim()).filter(Boolean).join("\n\n");

    const toolUses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (response.stop_reason !== "tool_use" || toolUses.length === 0) {
      // Only the final step's text goes to the customer: text written alongside a tool call can be
      // a working note ("still need X"), never meant for the customer.
      if (stepText) texts.push(stepText);
      break;
    }

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const t of toolUses) {
      let content: string;
      let isError = false;
      try {
        content = await executeTool(t.name, (t.input ?? {}) as Record<string, unknown>);
      } catch (e) {
        content = `Tool failed: ${(e as Error).message}`;
        isError = true;
      }
      results.push({ type: "tool_result", tool_use_id: t.id, content, is_error: isError });
    }
    history.push({ role: "user", content: results }); // all results in one message
  }

  const bubbles = texts.join("\n\n").split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean).slice(0, 3);
  return { bubbles, refused: false, usage };
}
