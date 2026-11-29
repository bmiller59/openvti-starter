// The HCP connect link: what the agent shows as its QR and the person's wallet
// (Keyring) scans to bind its approval to this agent and this grant request.
//
//   https://link.trustoverip.org/t#_from=<did:key z6Mk…>&_id=<uuid>&_type=/vti/flow/hcp-connect/0.1
//
// The same format as Keyring's reader `readHcpConnectLink` and writer
// `hcpConnectLink` (Keyring's packages/core/src/modules/connected-agents/hcp/connectLink.ts):
// exactly the members `_from`, `_id` and `_type`, in the fragment, at most 251
// UTF-8 bytes. `_from` is the agent's VID and must be an Ed25519 `did:key`;
// `_id` is the grant request's `threadId` without its `urn:uuid:` prefix, a
// lower-case v4 UUID. The link does not carry the VTA's DID: the agent and the
// wallet each know their VTA already (the agent from its configuration).

/** The longest link read, in UTF-8 bytes, inclusive (VTI-LNK-081). */
export const HCP_LINK_MAX_BYTES = 251;
export const HCP_CONNECT_TYPE = "/vti/flow/hcp-connect/0.1";
export const HCP_CONNECT_TYPE_ABSOLUTE = "https://link.trustoverip.org/vti/flow/hcp-connect/0.1";
const PREFIX = "https://link.trustoverip.org/t#";

/** An Ed25519 `did:key` (multibase base58btc, multicodec `0xed`). */
const CLIENT_VID = /^did:key:z6Mk[1-9A-HJ-NP-Za-km-z]{44}$/;
/** A lower-case v4 UUID. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MEMBERS = ["_from", "_id", "_type"] as const;

/** A connect link's parts. `threadId` is `urn:uuid:<uuid>`, the grant request's thread. */
export interface HcpConnectLink {
  clientVid: string;
  uuid: string;
  threadId: string;
}

/** True when `vid` is an Ed25519 `did:key`, the only VID a connect link can name. */
export function isEd25519DidKey(vid: string): boolean {
  return CLIENT_VID.test(vid);
}

/**
 * The connect link for the grant request on `threadId` (`urn:uuid:<lower-case v4 UUID>`)
 * from `clientVid` (an Ed25519 `did:key`), in the relative `_type` form. Throws on a
 * value Keyring's reader would refuse, so it never writes a link that cannot be scanned.
 */
export function hcpConnectLink(link: { clientVid: string; threadId: string }): string {
  if (!CLIENT_VID.test(link.clientVid)) throw new Error(`the agent's VID ${link.clientVid} is not an Ed25519 did:key: a connect link cannot name it`);
  const uuid = link.threadId.startsWith("urn:uuid:") ? link.threadId.slice("urn:uuid:".length) : "";
  if (!UUID.test(uuid)) throw new Error(`the threadId ${link.threadId} is not urn:uuid:<lower-case v4 UUID>`);
  const text = `${PREFIX}_from=${link.clientVid}&_id=${uuid}&_type=${HCP_CONNECT_TYPE}`;
  if (Buffer.byteLength(text, "utf8") > HCP_LINK_MAX_BYTES) throw new Error("the connect link is longer than 251 bytes");
  return text;
}

/**
 * The link's parts, or `undefined` when `text` is not exactly an HCP connect link
 * (the same rules as Keyring's `readHcpConnectLink`). What a stand-in wallet scans.
 */
export function readHcpConnectLink(text: string): HcpConnectLink | undefined {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > HCP_LINK_MAX_BYTES) return undefined;
  if (!text.startsWith(PREFIX)) return undefined;
  const values: Partial<Record<(typeof MEMBERS)[number], string>> = {};
  for (const part of text.slice(PREFIX.length).split("&")) {
    const eq = part.indexOf("=");
    if (eq < 0) return undefined;
    const name = part.slice(0, eq);
    if (!(MEMBERS as readonly string[]).includes(name)) return undefined;
    const member = name as (typeof MEMBERS)[number];
    if (values[member] !== undefined) return undefined;
    try {
      values[member] = decodeURIComponent(part.slice(eq + 1));
    } catch {
      return undefined;
    }
  }
  const { _from: clientVid, _id: uuid, _type: type } = values;
  if (clientVid === undefined || uuid === undefined || type === undefined) return undefined;
  if (!CLIENT_VID.test(clientVid) || !UUID.test(uuid)) return undefined;
  if (type !== HCP_CONNECT_TYPE && type !== HCP_CONNECT_TYPE_ABSOLUTE) return undefined;
  return { clientVid, uuid, threadId: `urn:uuid:${uuid}` };
}
