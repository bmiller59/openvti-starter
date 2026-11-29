// The consent effects of an `hcp/grants/request` held for the person: the VTA's
// V0 contract (VTI docs/05-design-notes/hcp.md §5.1, at VTI commit 216fd014b,
// blob 06537e4f6f85). The VTA writes one `task-consent` Effect per item, each
// with an open `kind`, a `summary` every surface must show, and a free
// `detail`:
//
//   hcpClient      one per request     clientId, name, operator
//   hcpCategory    one per category    category, description, actions
//   hcpPurpose     one per purpose     purpose, description; choose: true on the one the VTA adds when an
//                                      access detail names no purpose: it names the purpose approving allows
//                                      (VTI A3: the first configured purpose); there is nothing to pick
//   hcpUseUntil    one per request     maxUseSeconds
//   hcpGrantTerm   one per request     persistence ("temporary" in V0), expiresAt
//   hcpDirectives  one per request     followsDirectives
//
// Effects may come in any order. A kind this module does not know, or a known
// kind whose `detail` does not have the expected shape, falls back to its
// `summary`: the approval binds to the payload digest, not to these members,
// so a surface that ignores `detail` loses only structure.

/** One `task-consent` Effect as received (`task-consent/_shared/0.1` Effect). */
export interface Effect {
  kind: string;
  summary: string;
  path?: string;
  before?: unknown;
  after?: unknown;
  detail?: Record<string, unknown>;
}

export type ChecklistItem =
  | { kind: "hcpClient"; summary: string; clientId: string; name: string; operator: string }
  | { kind: "hcpCategory"; summary: string; category: string; description?: string; actions: string[] }
  | { kind: "hcpPurpose"; summary: string; purpose: string; description?: string; /** The agent named no purpose; approving allows this one. */ choose: boolean }
  | { kind: "hcpUseUntil"; summary: string; maxUseSeconds: number }
  | { kind: "hcpGrantTerm"; summary: string; persistence: string; expiresAt: string }
  | { kind: "hcpDirectives"; summary: string; followsDirectives: boolean }
  /** A kind this client does not know, or a known kind with an unexpected `detail`: shown by its summary. */
  | { kind: "summary"; summary: string; originalKind: string };

/** The kinds of the §5.1 contract, in the order the checklist shows them. */
export const KNOWN_KINDS = ["hcpClient", "hcpCategory", "hcpPurpose", "hcpUseUntil", "hcpGrantTerm", "hcpDirectives"] as const;

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** The `operator` member: VTA configuration, shown as received. A string, or an object with a `name` (and `id`). */
function operatorText(v: unknown): string | undefined {
  if (str(v)) return v;
  if (typeof v === "object" && v !== null) {
    const o = v as { name?: unknown; id?: unknown };
    if (str(o.name)) return str(o.id) ? `${o.name} (${o.id})` : o.name;
    if (str(o.id)) return o.id;
  }
  return undefined;
}

/** Reads one effect. Never throws: anything unexpected becomes a summary item. */
export function parseEffect(effect: Effect): ChecklistItem {
  const d = effect.detail ?? {};
  const fallback: ChecklistItem = { kind: "summary", summary: effect.summary, originalKind: effect.kind };
  switch (effect.kind) {
    case "hcpClient": {
      const operator = operatorText(d.operator);
      if (!str(d.clientId) || !str(d.name) || operator === undefined) return fallback;
      return { kind: "hcpClient", summary: effect.summary, clientId: d.clientId, name: d.name, operator };
    }
    case "hcpCategory": {
      if (!str(d.category)) return fallback;
      const actions = Array.isArray(d.actions) && d.actions.every(str) ? (d.actions as string[]) : [];
      const item: ChecklistItem = { kind: "hcpCategory", summary: effect.summary, category: d.category, actions };
      if (str(d.description)) item.description = d.description;
      return item;
    }
    case "hcpPurpose": {
      if (!str(d.purpose)) return fallback;
      const item: ChecklistItem = { kind: "hcpPurpose", summary: effect.summary, purpose: d.purpose, choose: d.choose === true };
      if (str(d.description)) item.description = d.description;
      return item;
    }
    case "hcpUseUntil":
      if (typeof d.maxUseSeconds !== "number" || !Number.isInteger(d.maxUseSeconds) || d.maxUseSeconds < 0) return fallback;
      return { kind: "hcpUseUntil", summary: effect.summary, maxUseSeconds: d.maxUseSeconds };
    case "hcpGrantTerm":
      if (!str(d.persistence) || !str(d.expiresAt) || Number.isNaN(Date.parse(d.expiresAt))) return fallback;
      return { kind: "hcpGrantTerm", summary: effect.summary, persistence: d.persistence, expiresAt: d.expiresAt };
    case "hcpDirectives":
      if (typeof d.followsDirectives !== "boolean") return fallback;
      return { kind: "hcpDirectives", summary: effect.summary, followsDirectives: d.followsDirectives };
    default:
      return fallback;
  }
}

/** What the person is asked to approve, read from the effects in whatever order they came. */
export interface Checklist {
  /** Every effect, read, in the order received. */
  items: ChecklistItem[];
  /** The client, when the effects named exactly one. */
  client?: Extract<ChecklistItem, { kind: "hcpClient" }>;
  categories: Extract<ChecklistItem, { kind: "hcpCategory" }>[];
  purposes: Extract<ChecklistItem, { kind: "hcpPurpose" }>[];
}

export function readChecklist(effects: readonly Effect[]): Checklist {
  const items = effects.map(parseEffect);
  const clients = items.filter((i): i is Extract<ChecklistItem, { kind: "hcpClient" }> => i.kind === "hcpClient");
  const purposes = items.filter((i): i is Extract<ChecklistItem, { kind: "hcpPurpose" }> => i.kind === "hcpPurpose");
  const checklist: Checklist = {
    items,
    categories: items.filter((i): i is Extract<ChecklistItem, { kind: "hcpCategory" }> => i.kind === "hcpCategory"),
    purposes,
  };
  if (clients.length === 1) checklist.client = clients[0];
  return checklist;
}

function duration(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
}

/**
 * The checklist as plain text, one line per item, grouped by kind in the
 * contract's order, with the unknown kinds (by their summary) last. Every value
 * comes from the VTA-signed request; nothing the agent wrote is shown.
 */
export function renderChecklist(checklist: Checklist): string {
  const lines: string[] = [];
  const order = (i: ChecklistItem) => (i.kind === "summary" ? KNOWN_KINDS.length : KNOWN_KINDS.indexOf(i.kind));
  const sorted = checklist.items.map((item, at) => ({ item, at })).sort((a, b) => order(a.item) - order(b.item) || a.at - b.at);
  for (const { item } of sorted) {
    switch (item.kind) {
      case "hcpClient":
        lines.push(`[ ] Agent: ${item.name}, run by ${item.operator} (${item.clientId})`);
        break;
      case "hcpCategory":
        lines.push(`[ ] ${item.actions.length > 0 ? item.actions.join(", ") : "access"}: ${item.category}${item.description ? ` (${item.description})` : ""}`);
        break;
      case "hcpPurpose":
        lines.push(
          item.choose
            ? `[ ] Purpose: ${item.description ?? item.purpose} (${item.purpose}); the agent named none, approving allows this one`
            : `[ ] Purpose: ${item.description ?? item.purpose} (${item.purpose})`,
        );
        break;
      case "hcpUseUntil":
        lines.push(`[ ] Each answer usable for up to ${duration(item.maxUseSeconds)} after it is read`);
        break;
      case "hcpGrantTerm":
        lines.push(`[ ] ${item.persistence === "temporary" ? "Temporary" : item.persistence} access, ends ${item.expiresAt}`);
        break;
      case "hcpDirectives":
        lines.push(`[ ] ${item.followsDirectives ? "Follows" : "Does not follow"} your directives`);
        break;
      case "summary":
        lines.push(`[ ] ${item.summary}`);
        break;
    }
  }
  return lines.join("\n");
}
