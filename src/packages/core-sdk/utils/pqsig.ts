import { indexerModels } from "algosdk";
import msgpack from "msgpack-lite";
import { A_SearchTransaction_PQSig } from "../types";

/**
 * The indexer's "pqsig" transaction signature as sent (base64), which algosdk's
 * model decodes to bytes. It is carried out-of-band on the Transaction
 * instance under this property. The IDB serializer (src/db/sdk-serializer.ts)
 * persists it alongside the model's encoding data.
 */
export const PQSIG_PROP = "_pqsig";

export function attachPqSig(
  txn: indexerModels.Transaction,
  pqsig: A_SearchTransaction_PQSig,
): void {
  (txn as unknown as Record<string, unknown>)[PQSIG_PROP] = pqsig;
}

export function getAttachedPqSig(
  txn: indexerModels.Transaction,
): A_SearchTransaction_PQSig | undefined {
  return (txn as unknown as Record<string, unknown>)[PQSIG_PROP] as
    | A_SearchTransaction_PQSig
    | undefined;
}

export function parsePqSig(raw: unknown): A_SearchTransaction_PQSig | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const obj = raw as Record<string, unknown>;
  const publicKey = obj["public-key"] ?? obj["publicKey"];
  const scheme = typeof obj["scheme"] === "string" ? obj["scheme"] : undefined;
  // Null for an "ls" program without arguments.
  const signature = obj["signature"] ?? (isProgramScheme({ scheme }) ? "" : undefined);
  if (typeof publicKey !== "string" || typeof signature !== "string") {
    return undefined;
  }
  const salt = obj["salt"];
  return {
    "public-key": publicKey,
    signature,
    scheme,
    salt:
      typeof salt === "number" || typeof salt === "string" ? salt : undefined,
  };
}

/** Printable ASCII, excluding DEL — what a scheme identifier may look like. */
function isReadable(value: string): boolean {
  return /^[\x20-\x7E]+$/.test(value);
}

/** Base64 is only plausible when the alphabet and the padded length both fit. */
function looksBase64(value: string): boolean {
  return value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

/**
 * Read the scheme identifier (e.g. "f1"). Indexers ship it both as plain text
 * and base64-encoded ("ZjE="), so only decode when the input actually looks
 * like base64 and yields readable text — Buffer's base64 decoder never throws
 * and happily turns a plain "f1" into a DEL byte.
 */
export function decodePqSigScheme(pqsig: Pick<A_SearchTransaction_PQSig, "scheme">): string {
  const raw = pqsig.scheme?.trim();
  if (!raw) return "";
  if (looksBase64(raw)) {
    const decoded = Buffer.from(raw, "base64").toString("utf-8");
    if (decoded && isReadable(decoded)) return decoded;
  }
  return raw;
}

/**
 * Schemes carried in the pqsig field, by go-algorand's protocol.SigScheme code. Despite the
 * field's name not all are post-quantum: from fnet6 it also carries ECDSA and Ed25519
 * signatures, and programs.
 */
const SCHEMES = new Map<string, { name: string; postQuantum: boolean; accountTooltip?: string }>([
  ["f1", { name: "Falcon-1024", postQuantum: true }],
  ["f5", { name: "Falcon-512", postQuantum: true }],
  ["m4", { name: "ML-DSA-44", postQuantum: true }],
  ["m6", { name: "ML-DSA-65", postQuantum: true }],
  ["m8", { name: "ML-DSA-87", postQuantum: true }],
  ["k1", { name: "ECDSA secp256k1", postQuantum: false }],
  ["r1", { name: "ECDSA secp256r1", postQuantum: false }],
  ["ed", {
    name: "Salted Ed25519",
    postQuantum: false,
    accountTooltip:
      "This account's transactions are signed with an Ed25519 key whose address is a salted hash of the public key rather than the key itself. Click to view the signature.",
  }],
  ["ls", {
    name: "Salted LogicSig",
    postQuantum: false,
    accountTooltip:
      "This account is controlled by a stateless smart contract (logic sig) whose address is a salted hash of the program. Click to view program source.",
  }],
]);

/** An "ls" entry holds a program rather than a public key. */
function isProgramScheme(pqsig: Pick<A_SearchTransaction_PQSig, "scheme">): boolean {
  return decodePqSigScheme(pqsig).toLowerCase() === "ls";
}

/** An absent scheme is read as "f1", the only one before fnet6. */
function lookupScheme(pqsig: A_SearchTransaction_PQSig | undefined) {
  const scheme = pqsig ? decodePqSigScheme(pqsig) : "";
  return SCHEMES.get(scheme.toLowerCase() || "f1");
}

/** Human-readable scheme name, or the raw code of an unknown scheme. */
export function pqSigSchemeLabel(
  pqsig: A_SearchTransaction_PQSig | undefined,
): string {
  return lookupScheme(pqsig)?.name ?? (pqsig ? decodePqSigScheme(pqsig) : "");
}

/** Whether the scheme is known to be post-quantum. */
export function isPostQuantumScheme(
  pqsig: A_SearchTransaction_PQSig | undefined,
): boolean {
  return lookupScheme(pqsig)?.postQuantum ?? false;
}

/** Account badge text: "PQ (Falcon-512)", "ECDSA secp256k1". */
export function pqSigAccountLabel(pqsig: A_SearchTransaction_PQSig): string {
  const label = pqSigSchemeLabel(pqsig);
  return isPostQuantumScheme(pqsig) ? `PQ (${label})` : label;
}

/**
 * Account badge tooltip: how the account signs. It is read off a txn the account sent, so when the
 * account is rekeyed the signer's address is not the account's own.
 */
export function pqSigAccountTooltip(pqsig: A_SearchTransaction_PQSig): string {
  return (
    lookupScheme(pqsig)?.accountTooltip ??
    `This account's transactions are signed with the ${pqSigSchemeLabel(pqsig)}${isPostQuantumScheme(pqsig) ? " post-quantum" : ""} signature scheme. Click to view the signature.`
  );
}

/**
 * The program and arguments (base64) of an "ls" entry, else undefined. The program is in the
 * public key field, and its arguments, as a msgpack array, in the signature field.
 */
export function pqSigProgram(
  pqsig: A_SearchTransaction_PQSig,
): { program: string; args: string[] } | undefined {
  if (!isProgramScheme(pqsig)) return undefined;
  // go-algorand encodes a nil argument as msgpack nil, not as empty bytes.
  const args: (Uint8Array | null)[] = pqsig.signature
    ? msgpack.decode(Buffer.from(pqsig.signature, "base64"))
    : [];
  return {
    program: pqsig["public-key"],
    args: args.map((arg) => Buffer.from(arg ?? []).toString("base64")),
  };
}
