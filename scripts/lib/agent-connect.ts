// Pure helpers for scripts/agent-connect-link.ts (tested without a VTA).

/** A did:key (the code Keyring's link screen shows is one) or a did:peer. Anything else is refused before it reaches the VTA. */
export function phoneDid(raw: string | undefined): string | undefined {
  const s = (raw ?? "").trim();
  return /^did:(key:z6Mk[1-9A-HJ-NP-Za-km-z]{30,}|peer:[0-9][A-Za-z0-9._:%-]{10,})$/.test(s) ? s : undefined;
}

/** The acl/grant 0.3 entry that makes the phone an unrestricted administrator of the lab VTA (the agent-connect guard asks for that). */
export function phoneAdminEntry(subject: string, label = "phone (agent-connect example)") {
  return {
    subject,
    role: "admin",
    act: { scope: "all" },
    keys: { scope: "all" },
    capabilities: { scope: "ceiling" },
    purposes: { scope: "any" },
    label,
  };
}

/** One line per ACL entry from an acl/list reply (field `entries`), newest first, so the phone's entry after it linked is on top. */
export function aclLines(reply: unknown): string[] {
  const list = Array.isArray(reply) ? reply : ((reply as any)?.entries ?? (reply as any)?.acl ?? []);
  if (!Array.isArray(list)) return [];
  const at = (e: any) => String(e?.createdAt ?? "");
  return [...list]
    .sort((x: any, y: any) => at(y).localeCompare(at(x)))
    .map((e: any) => `${e?.role ?? "?"}  ${e?.subject ?? e?.did ?? "?"}  ${e?.label ?? ""}`.trimEnd());
}
