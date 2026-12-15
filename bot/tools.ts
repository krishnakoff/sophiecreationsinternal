// Tool definitions for the Sophie assistant, plus a local (stub) implementation.
// In production, the same definitions are backed by Supabase (lead rows), Google Calendar
// (slots/bookings) and a WhatsApp alert to Krishna (handover).

import type Anthropic from "@anthropic-ai/sdk";

const nullableString = { type: ["string", "null"] } as const;
const nullableEnum = (values: string[]) => ({ anyOf: [{ type: "string", enum: values }, { type: "null" }] });

export const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: "update_lead",
    description:
      "Save what you have learned about this customer's request so the team sees the latest brief. Call it whenever you learn something new. Pass null for anything not known yet; known values you don't pass are kept.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        name: nullableString,
        email: nullableString,
        product: nullableEnum(["engagement_ring", "wedding_band", "tennis_bracelet", "gift_or_custom_piece", "earrings", "ready_made", "repair_or_resize", "wholesale_b2b", "other"]),
        occasion: nullableString,
        stone_type: nullableEnum(["lab_grown", "natural", "undecided", "gemstone", "none"]),
        specs: { ...nullableString, description: "Shape, carat/size, metal, setting, ring or wrist size, colour/clarity - short free text" },
        deadline: { ...nullableString, description: "When they need it, as they said it, plus an ISO date if clear" },
        location: nullableEnum(["hong_kong", "overseas"]),
        country: nullableString,
        budget: { ...nullableString, description: "As the customer said it, e.g. 'around HKD 20k' or 'under 10k'" },
        reference_photo: { type: ["boolean", "null"] },
        status: nullableEnum(["new", "qualifying", "qualified", "appointment", "handed_over", "not_a_fit"]),
        notes: { ...nullableString, description: "Anything else useful for the team" },
      },
      required: ["name", "email", "product", "occasion", "stone_type", "specs", "deadline", "location", "country", "budget", "reference_photo", "status", "notes"],
      additionalProperties: false,
    },
  },
  {
    name: "get_available_slots",
    description: "Get real upcoming free slots for a 15-minute consultation call or a showroom visit at our TST office. Only offer times returned by this tool.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["call", "showroom"] },
      },
      required: ["kind"],
      additionalProperties: false,
    },
  },
  {
    name: "book_slot",
    description: "Book a slot the customer chose (must be one returned by get_available_slots).",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["call", "showroom"] },
        start: { type: "string", description: "The slot's start exactly as returned by get_available_slots" },
        customer_name: { type: "string" },
      },
      required: ["kind", "start", "customer_name"],
      additionalProperties: false,
    },
  },
  {
    name: "handover_to_team",
    description: "Hand the conversation to Krishna/the team with a short summary. The team is alerted immediately.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        reason: {
          type: "string",
          enum: ["brief_complete", "appointment_booked", "asked_for_person", "repair_or_resize", "existing_order_or_payment", "complaint", "wholesale_b2b", "unanswerable_question", "other"],
        },
        summary: { type: "string", description: "2-4 lines: who, what they want, budget, deadline, next step" },
        urgency: { type: "string", enum: ["normal", "high"] },
      },
      required: ["reason", "summary", "urgency"],
      additionalProperties: false,
    },
  },
];

// ---- Local stub implementation (used by the simulator) ----

export type Lead = Record<string, unknown>;
export interface ConversationState {
  lead: Lead;
  handedOver: boolean;
  bookings: Array<{ kind: string; start: string; customer_name: string }>;
  events: string[];
}

export function newState(): ConversationState {
  return { lead: {}, handedOver: false, bookings: [], events: [] };
}

// Placeholder availability rules until Krishna confirms (calls 6-7pm weekdays, showroom Mon-Sat 11am-6pm).
function stubSlots(kind: "call" | "showroom", now: Date): string[] {
  const out: string[] = [];
  const hkt = (d: Date) => new Date(d.getTime() + 8 * 3600_000); // shift to read HKT fields via UTC getters
  for (let i = 1; out.length < 6 && i < 14; i++) {
    const day = new Date(now.getTime() + i * 86400_000);
    const h = hkt(day);
    const dow = h.getUTCDay(); // 0 Sun
    const ymd = h.toISOString().slice(0, 10);
    if (["2026-12-25", "2026-12-26", "2027-01-01"].includes(ymd)) continue;
    if (kind === "call" && dow >= 1 && dow <= 5) out.push(`${ymd} 18:00 HKT`, `${ymd} 18:30 HKT`);
    if (kind === "showroom" && dow >= 1 && dow <= 6) out.push(`${ymd} 11:00 HKT`, `${ymd} 15:00 HKT`);
  }
  return out.slice(0, 6);
}

export async function executeToolStub(
  name: string,
  input: Record<string, unknown>,
  state: ConversationState,
  now: Date,
): Promise<string> {
  switch (name) {
    case "update_lead": {
      for (const [k, v] of Object.entries(input)) if (v !== null && v !== undefined) state.lead[k] = v;
      state.events.push(`update_lead ${JSON.stringify(Object.fromEntries(Object.entries(input).filter(([, v]) => v !== null)))}`);
      return "saved";
    }
    case "get_available_slots": {
      const slots = stubSlots(input.kind as "call" | "showroom", now);
      state.events.push(`get_available_slots ${input.kind} -> ${slots.length} slots`);
      return JSON.stringify({ kind: input.kind, slots });
    }
    case "book_slot": {
      state.bookings.push(input as never);
      state.events.push(`book_slot ${JSON.stringify(input)}`);
      return JSON.stringify({ booked: true, ...input, location: input.kind === "showroom" ? "13C Alpha House, 27-33 Nathan Road, TST" : "We will call the customer's WhatsApp number" });
    }
    case "handover_to_team": {
      state.handedOver = true;
      state.events.push(`HANDOVER [${input.reason}/${input.urgency}] ${input.summary}`);
      return "Team alerted. Tell the customer someone from the team will pick it up shortly (next working day if outside 10am-7pm HKT).";
    }
    default:
      return `Unknown tool ${name}`;
  }
}
