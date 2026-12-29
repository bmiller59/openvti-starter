// One signed Trust Task to the VTA over TSP, for tasks the VTA refuses over plain HTTPS (for example hcp/management-client/set).
import { buildTrustTask, signOutboundTask } from "@openvtc/pnm-core";
import { classifyDocument, rfc3339 } from "@starter/vta-client";
import { documentSigner, type TspClient } from "./ping.js";

/** The VTA answered with a `trust-task-error`: `code` is its code, `reason` the detail's reason when it gives one. */
export class TspTaskError extends Error {
  constructor(readonly type: string, readonly code: string, message: string | undefined, readonly payload: unknown) {
    super(`${type.replace("https://trusttasks.org/spec/", "")}: ${code}${message ? ` (${message})` : ""}`);
    this.name = "TspTaskError";
  }
}

/** The payload of a reply to `request`. An error reply throws with its code; any other type, or a reply not from `vtaDid` to `ownDid`, is refused. */
export function taskPayload(request: { id?: string; type: string }, reply: any, ownDid: string, vtaDid: string): any {
  const r = classifyDocument(request, reply);
  if (reply?.issuer !== undefined && reply.issuer !== vtaDid) throw new Error(`the reply's issuer ${reply.issuer} is not the VTA ${vtaDid}`);
  if (reply?.recipient !== undefined && reply.recipient !== ownDid) throw new Error(`the reply is addressed to ${reply.recipient}, not to ${ownDid}`);
  if (r.kind === "error") throw new TspTaskError(request.type, r.code ?? "no code", reply?.payload?.message, reply?.payload);
  if (r.kind !== "response") throw new Error(`the reply to ${request.type} is not its response (${r.kind}: ${reply?.type})`);
  return reply.payload;
}

/** Sign `type` with `payload` as the connected client and send it to the VTA; returns the response payload. Never retried. */
export async function tspTask(client: Pick<TspClient, "did" | "session" | "signing">, vtaDid: string, type: string, payload: unknown, timeoutMs = 20_000): Promise<any> {
  const doc = buildTrustTask(type, payload as any, { issuer: client.did, recipient: vtaDid, issuedAt: rfc3339() });
  await signOutboundTask(doc, documentSigner(client.signing, "authentication"));
  const reply = await client.session.request(doc, timeoutMs, (d) => d.threadId === doc.id);
  return taskPayload(doc, reply, client.did, vtaDid);
}
