// Block size, counted the way go-algorand counts it (ledger/eval/eval.go transactionGroup): the sum
// of each payset entry's canonical msgpack length (SignedTxnInBlock.GetEncodedLength), checked against
// the protocol's MaxTxnBytesPerBlock. The header and certificate don't count.
//
// The indexer serves blocks as JSON, so each entry's encoded length is rebuilt from the indexer model
// by walking go-algorand's codec layout and counting bytes (nothing is actually encoded):
// struct = map of its non-zero fields (omitempty), []byte/[N]byte = bin, string = str, all-zero fixed
// arrays and zero addresses are omitted, uints use the smallest msgpack int.

import { indexerModels } from "algosdk";
import { getAttachedPqSig } from "./pqsig";

type Txn = indexerModels.Transaction;
type Num = number | bigint | undefined | null;
type Bytes = Uint8Array | undefined | null;
type AddressLike = string | { publicKey: Uint8Array } | undefined | null;

const ZERO_ADDRESS = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ";

// ---- msgpack sizes ----

function uintLen(v: number | bigint): number {
  if (v < 128) return 1;
  if (v < 0x100) return 2;
  if (v < 0x10000) return 3;
  if (v < 0x100000000) return 5;
  return 9;
}
const binLen = (n: number) => (n < 0x100 ? 2 : n < 0x10000 ? 3 : 5) + n;
const strLen = (n: number) => (n < 32 ? 1 : n < 0x100 ? 2 : n < 0x10000 ? 3 : 5) + n;
const mapHdr = (n: number) => (n < 16 ? 1 : n < 0x10000 ? 3 : 5);
const arrHdr = mapHdr;

const utf8 = new TextEncoder();
const utf8Len = (s: string) => {
  // ASCII fast path: most strings here (txn types, genesis IDs, asset names) are ASCII.
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0x7f) return utf8.encode(s).length;
  return s.length;
};
const b64Len = (s: string) => {
  if (!s) return 0;
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  return (s.length * 3) / 4 - pad;
};
const isZero = (b: Uint8Array) => {
  for (let i = 0; i < b.length; i++) if (b[i] !== 0) return false;
  return true;
};
const addrKey = (a: AddressLike): string | undefined => {
  if (!a) return undefined;
  return typeof a === "string" ? a : a.toString();
};
const isZeroAddress = (a: AddressLike) =>
  !a || (typeof a === "string" ? a === ZERO_ADDRESS || a === "" : isZero(a.publicKey));

/** One msgpack map being sized: a go-algorand struct (or map) with omitempty fields. */
class M {
  n = 0;
  b = 0;
  key(k: string) {
    this.n++;
    this.b += strLen(k.length); // codec keys are ASCII
  }
  uint(k: string, v: Num) {
    if (v == null || v == 0) return;
    this.key(k);
    this.b += uintLen(v);
  }
  bool(k: string, v: boolean | undefined) {
    if (!v) return;
    this.key(k);
    this.b += 1;
  }
  /** []byte: omitted when empty. */
  bin(k: string, v: Bytes) {
    if (!v || v.length === 0) return;
    this.key(k);
    this.b += binLen(v.length);
  }
  /** [N]byte: omitted when all zero. */
  fixed(k: string, v: Bytes) {
    if (!v || v.length === 0 || isZero(v)) return;
    this.key(k);
    this.b += binLen(v.length);
  }
  addr(k: string, v: AddressLike) {
    if (isZeroAddress(v)) return;
    this.key(k);
    this.b += 34;
  }
  /** Go string field, given its byte length. */
  str(k: string, byteLen: number) {
    if (!byteLen) return;
    this.key(k);
    this.b += strLen(byteLen);
  }
  /** A nested struct/map/array whose own size is already known; omitted when zero. */
  sub(k: string, size: number) {
    if (!size) return;
    this.key(k);
    this.b += size;
  }
  /** Bytes of this map, or 0 when it has no fields (so a parent omits it). */
  size() {
    return this.n ? mapHdr(this.n) + this.b : 0;
  }
}

function arr<T>(items: T[] | undefined | null, itemSize: (t: T) => number): number {
  if (!items || items.length === 0) return 0;
  let s = arrHdr(items.length);
  for (const it of items) s += itemSize(it);
  return s;
}
const addrArr = (a: AddressLike[] | undefined) => arr(a, () => 34);
const uintArr = (a: Num[] | undefined) => arr(a, (v) => (v == null || v == 0 ? 1 : uintLen(v)));
const binArr = (a: Bytes[] | undefined) => arr(a, (v) => binLen(v?.length ?? 0));

// ---- signatures ----

/** PQSig, from the indexer model or the raw (base64) form attached by the transaction client. */
type PQSigLike = { pkLen: number; sigLen: number; scheme?: string; salt?: Num };

function pqsigSize(pq: PQSigLike | undefined): number {
  if (!pq) return 0;
  const m = new M();
  // protocol.PQScheme is [2]byte; the indexer ships it as text ("f1") or base64 ("ZjE=").
  if (pq.scheme) m.sub("sch", binLen(2));
  m.uint("slt", pq.salt);
  if (pq.pkLen) m.sub("pk", binLen(pq.pkLen));
  if (pq.sigLen) m.sub("sig", binLen(pq.sigLen));
  return m.size();
}

function modelPqSig(pq: indexerModels.TransactionSignaturePQsig | undefined): PQSigLike | undefined {
  if (!pq) return undefined;
  return { pkLen: pq.publicKey?.length ?? 0, sigLen: pq.signature?.length ?? 0, scheme: pq.scheme, salt: pq.salt };
}

function attachedPqSig(txn: Txn): PQSigLike | undefined {
  const raw = getAttachedPqSig(txn);
  if (!raw) return undefined;
  return {
    pkLen: b64Len(raw["public-key"]),
    sigLen: b64Len(raw.signature),
    scheme: raw.scheme,
    salt: raw.salt == null ? undefined : Number(raw.salt),
  };
}

function msigSize(ms: indexerModels.TransactionSignatureMultisig | undefined): number {
  if (!ms) return 0;
  const m = new M();
  m.uint("v", ms.version);
  m.uint("thr", ms.threshold);
  m.sub(
    "subsig",
    arr(ms.subsignature, (s) => {
      const sm = new M();
      sm.fixed("pk", s.publicKey);
      sm.fixed("s", s.signature);
      return sm.size() || 1;
    }),
  );
  return m.size();
}

function lsigSize(ls: indexerModels.TransactionSignatureLogicsig | undefined): number {
  if (!ls) return 0;
  const m = new M();
  m.bin("l", ls.logic);
  m.fixed("sig", ls.signature);
  m.sub("msig", msigSize(ls.multisigSignature));
  m.sub("lmsig", msigSize(ls.logicMultisigSignature));
  m.sub("pqsig", pqsigSize(modelPqSig(ls.pqsig)));
  m.sub("arg", binArr(ls.args));
  return m.size();
}

// ---- transaction fields ----

const ON_COMPLETION: Record<string, number> = {
  noop: 0,
  optin: 1,
  closeout: 2,
  clear: 3,
  update: 4,
  delete: 5,
};

function schemaSize(s: indexerModels.StateSchema | undefined): number {
  if (!s) return 0;
  const m = new M();
  m.uint("nui", s.numUint);
  m.uint("nbs", s.numByteSlice);
  return m.size();
}

function assetParamsSize(p: indexerModels.AssetParams | undefined): number {
  if (!p) return 0;
  const m = new M();
  m.uint("t", p.total);
  m.uint("dc", p.decimals);
  m.bool("df", p.defaultFrozen);
  // Go strings, which may hold any bytes: the *B64 fields carry them exactly.
  m.str("un", p.unitNameB64?.length ?? utf8Len(p.unitName ?? ""));
  m.str("an", p.nameB64?.length ?? utf8Len(p.name ?? ""));
  m.str("au", p.urlB64?.length ?? utf8Len(p.url ?? ""));
  m.fixed("am", p.metadataHash);
  m.addr("m", p.manager);
  m.addr("r", p.reserve);
  m.addr("f", p.freeze);
  m.addr("c", p.clawback);
  return m.size();
}

/**
 * Box refs: index 0 is the called app, otherwise 1 + its position in the foreign apps. The indexer
 * keeps the two apart: app 0 for index 0, the app's ID for an explicit index (even of the called app).
 */
function boxesSize(app: indexerModels.TransactionApplication): number {
  const foreign = app.foreignApps ?? [];
  return arr(app.boxReferences, (br) => {
    const m = new M();
    const ref = BigInt(br.app ?? 0);
    if (ref !== 0n) m.uint("i", foreign.findIndex((a) => BigInt(a) === ref) + 1);
    m.bin("n", br.name);
    return m.size() || 1;
  });
}

/**
 * Holding/locals refs to the sender that the indexer can't tell apart: it shows both index 0 and an explicit
 * index to an access entry holding the sender's address as that address, and go encodes the latter in 3 more
 * bytes ("d" + uint). Counted as 0 (the usual form); blockSize resolves these against the header's load.
 * Reset by blockTxnBytes.
 */
let ambiguousSenderRefs = 0;

/** Access list entries; holding/locals/box refer to other entries by 1-based position (0 = sender/this app). */
function accessSize(app: indexerModels.TransactionApplication, sender: string): number {
  const al = app.access;
  if (!al || al.length === 0) return 0;
  const appId = BigInt(app.applicationId ?? 0);
  const posOf = (pred: (r: indexerModels.ResourceRef) => boolean) => {
    const i = al.findIndex(pred);
    return i >= 0 ? i + 1 : 1;
  };
  const addrIdx = (a: AddressLike) => {
    const k = addrKey(a);
    if (!k) return 0;
    if (k === sender) {
      if (al.some((r) => !!r.address && addrKey(r.address) === k)) ambiguousSenderRefs++;
      return 0;
    }
    return posOf((r) => !!r.address && addrKey(r.address) === k);
  };
  const assetIdx = (id: Num) => posOf((r) => r.assetId != null && BigInt(r.assetId) === BigInt(id ?? 0));
  // As with box refs, 0 means the called app; an ID points at that app's access entry.
  const appIdx = (id: Num) => {
    const v = BigInt(id ?? 0);
    if (v === 0n) return 0;
    const i = al.findIndex((r) => r.applicationId != null && BigInt(r.applicationId) === v);
    return i >= 0 ? i + 1 : v === appId ? 0 : 1;
  };
  return arr(al, (r) => {
    const m = new M();
    m.addr("d", r.address);
    m.uint("s", r.assetId);
    m.uint("p", r.applicationId);
    if (r.holding) {
      const h = new M();
      h.uint("d", addrIdx(r.holding.address));
      h.uint("s", assetIdx(r.holding.asset));
      m.sub("h", h.size());
    }
    if (r.local) {
      const l = new M();
      l.uint("d", addrIdx(r.local.address));
      l.uint("p", appIdx(r.local.app));
      m.sub("l", l.size());
    }
    if (r.box) {
      const b = new M();
      b.uint("i", appIdx(r.box.app));
      b.bin("n", r.box.name);
      m.sub("b", b.size());
    }
    return m.size() || 1;
  });
}

function proofSize(p: indexerModels.MerkleArrayProof | undefined): number {
  if (!p) return 0;
  const m = new M();
  m.sub("pth", binArr(p.path));
  const hf = new M();
  hf.uint("t", p.hashFactory?.hashType);
  m.sub("hsh", hf.size());
  m.uint("td", p.treeDepth);
  return m.size();
}

function stateProofSize(sp: indexerModels.StateProofFields | undefined): number {
  if (!sp) return 0;
  const m = new M();
  m.bin("c", sp.sigCommit);
  m.uint("w", sp.signedWeight);
  m.sub("S", proofSize(sp.sigProofs));
  m.sub("P", proofSize(sp.partProofs));
  m.uint("v", sp.saltVersion);
  const reveals = sp.reveals ?? [];
  if (reveals.length) {
    let r = mapHdr(reveals.length);
    for (const rv of reveals) {
      r += rv.position ? uintLen(rv.position) : 1;
      const rm = new M();
      const slot = new M();
      const sig = rv.sigSlot?.signature;
      if (sig) {
        const sm = new M();
        sm.bin("sig", sig.falconSignature);
        sm.uint("idx", sig.merkleArrayIndex);
        sm.sub("prf", proofSize(sig.proof));
        const vk = new M();
        vk.fixed("k", sig.verifyingKey);
        sm.sub("vkey", vk.size());
        slot.sub("s", sm.size());
      }
      slot.uint("l", rv.sigSlot?.lowerSigWeight);
      rm.sub("s", slot.size());
      const part = new M();
      const ver = new M();
      ver.fixed("cmt", rv.participant?.verifier?.commitment);
      ver.uint("lf", rv.participant?.verifier?.keyLifetime);
      part.sub("p", ver.size());
      part.uint("w", rv.participant?.weight);
      rm.sub("p", part.size());
      r += rm.size() || 1;
    }
    m.sub("r", r);
  }
  m.sub("pr", uintArr(sp.positionsToReveal));
  return m.size();
}

function stateProofMsgSize(msg: indexerModels.IndexerStateProofMessage | undefined): number {
  if (!msg) return 0;
  const m = new M();
  m.bin("b", msg.blockHeadersCommitment);
  m.bin("v", msg.votersCommitment);
  m.uint("P", msg.lnProvenWeight);
  m.uint("f", msg.firstAttestedRound);
  m.uint("l", msg.latestAttestedRound);
  return m.size();
}

function heartbeatSize(hb: indexerModels.TransactionHeartbeat | undefined): number {
  if (!hb) return 0;
  const m = new M();
  m.addr("a", hb.hbAddress);
  const prf = new M();
  prf.fixed("s", hb.hbProof?.hbSig);
  prf.fixed("p", hb.hbProof?.hbPk);
  prf.fixed("p2", hb.hbProof?.hbPk2);
  prf.fixed("p1s", hb.hbProof?.hbPk1sig);
  prf.fixed("p2s", hb.hbProof?.hbPk2sig);
  m.sub("prf", prf.size());
  m.fixed("sd", hb.hbSeed);
  m.fixed("vid", hb.hbVoteId);
  m.uint("kd", hb.hbKeyDilution);
  m.bool("c", hb.hbChallengeDiscount);
  // A non-nil *HeartbeatTxnFields is encoded even when empty.
  return m.size() || 1;
}

/** transactions.Transaction, with the block's genesis ID/hash already stripped. */
function txnSize(t: Txn): number {
  const m = new M();
  m.str("type", t.txType?.length ?? 0);
  m.addr("snd", t.sender);
  m.uint("fee", t.fee);
  m.uint("fv", t.firstValid);
  m.uint("lv", t.lastValid);
  m.bin("note", t.note);
  m.fixed("grp", t.group);
  m.fixed("lx", t.lease);
  m.addr("rekey", t.rekeyTo);

  const kr = t.keyregTransaction;
  if (kr) {
    m.fixed("votekey", kr.voteParticipationKey);
    m.fixed("selkey", kr.selectionParticipationKey);
    m.fixed("sprfkey", kr.stateProofKey);
    m.uint("votefst", kr.voteFirstValid);
    m.uint("votelst", kr.voteLastValid);
    m.uint("votekd", kr.voteKeyDilution);
    m.bool("nonpart", kr.nonParticipation);
  }
  const pay = t.paymentTransaction;
  if (pay) {
    m.addr("rcv", pay.receiver);
    m.uint("amt", pay.amount);
    m.addr("close", pay.closeRemainderTo);
  }
  const acfg = t.assetConfigTransaction;
  if (acfg) {
    m.uint("caid", acfg.assetId);
    m.sub("apar", assetParamsSize(acfg.params));
  }
  const axfer = t.assetTransferTransaction;
  if (axfer) {
    m.uint("xaid", axfer.assetId);
    m.uint("aamt", axfer.amount);
    m.addr("asnd", axfer.sender);
    m.addr("arcv", axfer.receiver);
    m.addr("aclose", axfer.closeTo);
  }
  const afrz = t.assetFreezeTransaction;
  if (afrz) {
    m.addr("fadd", afrz.address);
    m.uint("faid", afrz.assetId);
    m.bool("afrz", afrz.newFreezeStatus);
  }
  const app = t.applicationTransaction;
  if (app) {
    m.uint("apid", app.applicationId);
    const oc = app.onCompletion ?? "noop";
    m.uint("apan", Object.prototype.hasOwnProperty.call(ON_COMPLETION, oc) ? ON_COMPLETION[oc] : 0);
    m.sub("apaa", binArr(app.applicationArgs));
    m.sub("apat", addrArr(app.accounts));
    m.sub("apas", uintArr(app.foreignAssets));
    m.sub("apfa", uintArr(app.foreignApps));
    m.sub("al", accessSize(app, t.sender));
    m.sub("apbx", boxesSize(app));
    m.sub("apls", schemaSize(app.localStateSchema));
    m.sub("apgs", schemaSize(app.globalStateSchema));
    m.bin("apap", app.approvalProgram);
    m.bin("apsu", app.clearStateProgram);
    m.uint("apep", app.extraProgramPages);
    m.uint("aprv", app.rejectVersion);
  }
  const stpf = t.stateProofTransaction;
  if (stpf) {
    m.uint("sptype", stpf.stateProofType);
    m.sub("sp", stateProofSize(stpf.stateProof));
    m.sub("spmsg", stateProofMsgSize(stpf.message));
  }
  if (t.heartbeatTransaction) m.sub("hb", heartbeatSize(t.heartbeatTransaction));
  return m.size();
}

function stateDeltaSize(kvs: indexerModels.EvalDeltaKeyValue[] | undefined): number {
  if (!kvs || kvs.length === 0) return 0;
  let s = mapHdr(kvs.length);
  for (const kv of kvs) {
    s += strLen(b64Len(kv.key));
    const vd = new M();
    vd.uint("at", kv.value?.action);
    vd.str("bs", b64Len(kv.value?.bytes ?? ""));
    vd.uint("ui", kv.value?.uint);
    s += vd.size() || 1;
  }
  return s;
}

/** transactions.EvalDelta; local delta keys index [sender, ...accounts, ...sharedAccts]. */
function evalDeltaSize(t: Txn, applyIds: boolean): number {
  const m = new M();
  m.sub("gd", stateDeltaSize(t.globalStateDelta));
  const lds = t.localStateDelta;
  if (lds && lds.length) {
    const accounts = (t.applicationTransaction?.accounts ?? []).map(addrKey);
    let ld = mapHdr(lds.length);
    let shared = 0;
    for (const d of lds) {
      const a = addrKey(d.address);
      let idx = a === t.sender ? 0 : accounts.indexOf(a) + 1;
      if (idx === 0 && a !== t.sender) idx = accounts.length + 1 + shared++;
      ld += idx === 0 ? 1 : uintLen(idx);
      ld += stateDeltaSize(d.delta) || 1;
    }
    m.sub("ld", ld);
    if (shared) m.sub("sa", arrHdr(shared) + 34 * shared);
  }
  m.sub("lg", arr(t.logs, (l) => strLen(l.length)));
  m.sub("itx", arr(t.innerTxns, (it) => {
    const im = new M();
    addStwad(im, it, false, applyIds);
    return im.size();
  }));
  return m.size();
}

/** Fields of SignedTxnWithAD, added into the caller's map (Go embeds them, so they flatten). */
function addStwad(m: M, t: Txn, topLevel: boolean, applyIds: boolean) {
  if (topLevel) {
    const sig = t.signature;
    m.fixed("sig", sig?.sig);
    m.sub("msig", msigSize(sig?.multisig));
    m.sub("lsig", lsigSize(sig?.logicsig));
    m.sub("pqsig", pqsigSize(modelPqSig(sig?.pqsig) ?? attachedPqSig(t)));
    m.addr("sgnr", t.authAddr);
  }
  m.sub("txn", txnSize(t));
  // ApplyData
  m.uint("ca", t.closingAmount ?? t.paymentTransaction?.closeAmount);
  m.uint("aca", t.assetTransferTransaction?.closeAmount);
  m.uint("rs", t.senderRewards);
  m.uint("rr", t.receiverRewards);
  m.uint("rc", t.closeRewards);
  m.sub("dt", evalDeltaSize(t, applyIds));
  if (applyIds) {
    m.uint("caid", t.createdAssetIndex);
    m.uint("apid", t.createdApplicationIndex);
  }
}

/** Encoded length of one top-level transaction as it sits in the block (SignedTxnInBlock). */
export function signedTxnInBlockBytes(t: Txn, protocol = ""): number {
  const m = new M();
  addStwad(m, t, true, !PRE_V30.has(protocolKey(protocol)));
  // EncodeSignedTxn strips the genesis ID (flagging hgi) and, under RequireGenesisHash, the hash too.
  m.bool("hgi", !!t.genesisId);
  return m.size();
}

// ---- protocol limits ----

/** Protocols are spec-commit URLs (or bare tokens); key by the trailing hash/token. */
const protocolKey = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** v7-v29 (and the pre-v18 spec URLs): no inner transactions, so ApplyData carries no created IDs. */
const PRE_V30 = new Set([
  "v7", "v8", "v9", "v10", "v11", "v12",
  "0c8a9dc44d7368cc266d5407b79fb3311f4fc795", // v13
  "2526b6ae062b4fe5e163e06e41e1d9b9219135a9", // v14
  "a26ed78ed8f834e2b9ccb6eb7d3ee9f629a6e622", // v15
  "22726c9dcd12d9cddce4a8bd7e8ccaa707f74101", // v16
  "5615adc36bad610c7f165fa2967f4ecfa75125f0", // v17
  "6c6bd668be0ab14098e51b37e806c509f7b7e31f", // v18
  "0e196e82bfd6e327994bec373c4cc81bc878ef5c", // v19
  "4a9db6a25595c6fd097cf9cc137cc83027787eaa", // v20
  "8096e2df2da75c3339986317f9abe69d4fa86b4b", // v21
  "57016b942f6d97e6d4c0688b373bb0a2fc85a1a2", // v22
  "e5f565421d720c6f75cdd186f7098495caf9101f", // v23
  "3a83c4c743f8b17adfd73944b4319c25722a6782", // v24
  "bea19289bf41217d2c0af30522fa222ef1366466", // v25
  "ac2255d586c4474d4ebcf3809acccb59b7ef34ff", // v26
  "d050b3cade6d5c664df8bd729bf219f179812595", // v27
  "65b4ab3266c52c56a0fa7d591754887d68faad0a", // v28
  "abc54f79f9ad679d2d22f0fb9909fb005c16f8a1", // v29
]);

/** v30-v32: inner transactions, but still the original 1,000,000-byte block. */
const V30_TO_V32 = new Set([
  "bc36005dbd776e6d1eaf0c560619bb183215645c", // v30
  "85e6db1fdbdef00aa232c75199e10dc5fe9498f6", // v31
  "d5ac876d7ede07367dbaa26e149aa42589aac1f7", // v32
]);

/** MaxTxnBytesPerBlock for a protocol (config/consensus.go): 1,000,000 until v33, 5 MiB after. */
export function maxTxnBytesPerBlock(protocol: string): number {
  const key = protocolKey(protocol);
  if (PRE_V30.has(key) || V30_TO_V32.has(key)) return 1_000_000;
  if (key === "alpha1") return 5_000_000;
  return 5 * 1024 * 1024;
}

/** Bytes each ambiguous sender ref may add: a "d" key and a small uint. */
const AMBIGUOUS_REF_BYTES = 3;

export interface BlockSize {
  /** Sum of the payset entries' encoded lengths: what go-algorand checks against the limit. */
  bytes: number;
  /** MaxTxnBytesPerBlock of the block's protocol. */
  limit: number;
  /** bytes / limit, 0..1. */
  fill: number;
  /**
   * How `bytes` relates to the header's `load` (LoadTracking, v42+): "match" when the count reproduces it,
   * "none" when the block has no load, "load" when they disagree and bytes/fill come from load instead,
   * which is accurate to the nearest ~5 bytes (load is millionths of the limit). "match" means consistent
   * with load, i.e. within one load unit (~5 bytes); every sample block checked was byte-exact.
   */
  check: "match" | "none" | "load";
  /** Bytes the count may be short by (ambiguous access-list refs) when load couldn't settle it; else 0. */
  uncertain: number;
}

/**
 * The indexer lists the proposer payout as an extra, unsigned pay txn (fee sink -> proposer) that is
 * not in the block's payset. Every real top-level pay txn is signed.
 */
function isSyntheticPayout(t: Txn, block: indexerModels.Block): boolean {
  if (t.txType !== "pay" || !block.proposerPayout) return false;
  const s = t.signature;
  if (s?.sig || s?.multisig || s?.logicsig || s?.pqsig || getAttachedPqSig(t)) return false;
  const pay = t.paymentTransaction;
  return !!pay && BigInt(pay.amount) === BigInt(block.proposerPayout) && addrKey(pay.receiver) === addrKey(block.proposer);
}

/** Transaction bytes of a block as go-algorand counts them. */
export function blockTxnBytes(block: indexerModels.Block): number {
  const protocol = block.upgradeState?.currentProtocol ?? "";
  ambiguousSenderRefs = 0;
  let total = 0;
  for (const t of block.transactions ?? []) {
    if (isSyntheticPayout(t, block)) continue;
    total += signedTxnInBlockBytes(t, protocol);
  }
  return total;
}

/** go-algorand's ComputeLoad: millionths of the limit, rounded down, capped at 1,000,000. */
function computeLoad(bytes: number, limit: number): number {
  return Math.min(Number((1_000_000n * BigInt(bytes)) / BigInt(limit)), 1_000_000);
}

export function blockSize(block: indexerModels.Block): BlockSize {
  const counted = blockTxnBytes(block);
  const ambiguous = ambiguousSenderRefs;
  const limit = maxTxnBytesPerBlock(block.upgradeState?.currentProtocol ?? "");
  const result = (bytes: number, check: BlockSize["check"], uncertain = 0): BlockSize =>
    ({ bytes, limit, fill: bytes / limit, check, uncertain });
  // Zero load is omitted from the header, so absent only means "nothing to check" on older protocols.
  if (block.load == null) return result(counted, "none", ambiguous * AMBIGUOUS_REF_BYTES);
  const load = Number(block.load);
  // Each ambiguous ref is 0 or 3 bytes: keep the readings the header's load agrees with.
  const fits: number[] = [];
  for (let k = 0; k <= ambiguous; k++) {
    const bytes = counted + k * AMBIGUOUS_REF_BYTES;
    if (computeLoad(bytes, limit) === load) fits.push(bytes);
  }
  if (fits.length) return result(fits[0], "match", fits[fits.length - 1] - fits[0]);
  // The count missed something (a txn field this code doesn't know yet): trust the consensus value.
  console.warn(`blockSize: round ${block.round} counted ${counted} bytes, header load ${load}; using load`);
  return { ...result(Math.ceil((load * limit) / 1_000_000), "load"), fill: load / 1_000_000 };
}
