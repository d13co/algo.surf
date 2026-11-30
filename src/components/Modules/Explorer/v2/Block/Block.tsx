import React, { Suspense, useMemo } from "react";
import { Outlet, useParams } from "react-router-dom";
import { useRoundHref, useRoundNavigate } from "src/hooks/useRound";
import { useHotkeys } from "react-hotkeys-hook";
import { CoreBlock } from "src/packages/core-sdk/classes/core/CoreBlock";
import { useBlock, useBlockHash } from "src/hooks/useBlock";
import LinkToAccount from "../Links/LinkToAccount";
import LinkToBlock from "../Links/LinkToBlock";
import LoadingTile from "src/components/v2/LoadingTile";
import CustomError from "../CustomError";
import Copyable from "src/components/v2/Copyable";
import NumberFormat from "react-number-format";
import RecordPageHeader from "src/components/v2/RecordPageHeader";
import MultiDateViewer, { DateSwitcher } from "src/components/v2/MultiDateViewer";
import AlgoIcon from "../../AlgoIcon/AlgoIcon";
import useTitle from "src/components/Common/UseTitle/UseTitle";
import { microalgosToAlgos } from "src/utils/common";
import { ArrowLeftFromLine, ArrowRightFromLine, TriangleAlert, Info } from "lucide-react";
import TabsUnderline from "src/components/v2/shadcn-studio/tabs/tabs-11";
import BlockUpgradeCard from "./BlockUpgradeCard";
import BlockProtocol from "./BlockProtocol";
import { blockSize } from "src/packages/core-sdk/utils/blockSize";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "src/components/v2/ui/tooltip";

const txnTypeMap: Record<string, [string, string]> = {
  appl: ["app", "application"],
  axfer: ["asset", "asset transfer"],
  afrz: ["freeze", "asset freeze"],
  acfg: ["asset cfg", "asset configuration"],
  pay: ["algo", "algo payment"],
  stpf: ["state proof", "state proof"],
  keyreg: ["keyreg", "key registration"],
  hb: ["heartbeat", "heartbeat"],
};

/** Blocks a Shift+arrow jumps. */
const BLOCK_JUMP = 100;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / 1024 / 1024).toFixed(2)} MiB`;
}

function formatFill(fill: number): string {
  const pct = fill * 100;
  return `${pct >= 10 ? pct.toFixed(1) : pct.toFixed(2)}%`;
}

function Block(): JSX.Element {
  const navigate = useRoundNavigate();
  const roundHref = useRoundHref();
  const params = useParams();
  const { id } = params;
  const numId = Number(id);

  const { data: blockInfo, isLoading, isError, error } = useBlock(numId);
  const { data: blockHash } = useBlockHash(numId);

  const blockInstance = blockInfo ? new CoreBlock(blockInfo) : null;
  const size = useMemo(() => {
    if (!blockInfo) return null;
    // An unexpected txn shape must hide the cell, not take the page down.
    try {
      return blockSize(blockInfo);
    } catch (e) {
      console.warn("blockSize failed", e);
      return null;
    }
  }, [blockInfo]);
  const sizeApprox = !!size && (size.check === "load" || size.uncertain > 0);

  useTitle(`Block ${id}`);

  // Block 1 is the floor: stepping back from it would only reach the
  // genesis round and then negative rounds, neither of which is a page.
  const hasPrev = numId > 1;
  const goToPrev = (step = 1) => {
    if (hasPrev) navigate(`/block/${Math.max(1, numId - step)}/transactions`);
  };
  const goToNext = (step = 1) => navigate(`/block/${numId + step}/transactions`);

  useHotkeys("left", () => goToPrev(), [numId]);
  useHotkeys("right", () => goToNext(), [numId]);
  // Shift jumps further. v4 matches modifiers exactly, so plain arrows don't fire these.
  useHotkeys("shift+left", () => goToPrev(BLOCK_JUMP), [numId]);
  useHotkeys("shift+right", () => goToNext(BLOCK_JUMP), [numId]);

  const txnTypes = blockInstance ? blockInstance.getTransactionsTypesCount() : {};
  const txnTypesList = Object.keys(txnTypes);
  const proposer = blockInstance?.getProposer() ?? "";
  const bonus = blockInstance?.getBonus() ?? 0;
  const suspendedAccounts = blockInstance?.getSuspendedAccounts() ?? [];

  return (
    <div className="mt-5">
      <div>
        {isError ? (
          <CustomError error={error?.message} />
        ) : (
          <div>
            <RecordPageHeader
              label="Block"
              id={<><span className="select-none">#</span>{blockInstance?.getRound() ?? id}</>}
              copyValue={numId}
              nowrap={false}
              jsonViewer={{
                filename: `block-${id}.json`,
                obj: () => blockInstance?.toJSON() ?? {},
                dataKey: blockInfo,
                title: `Block ${id}`,
                api: Number.isFinite(numId)
                  ? {
                      // algod serves blocks as msgpack unless asked otherwise.
                      algod: `/v2/blocks/${numId}?format=json`,
                      indexer: `/v2/blocks/${numId}`,
                    }
                  : undefined,
              }}
              openIn={{ pageType: "block", id }}
            >
              <div className="flex items-center gap-1 shrink-0 ml-auto md:ml-0">
                <a
                  href={hasPrev ? roundHref(`/block/${numId - 1}/transactions`) : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    goToPrev();
                  }}
                  className={
                    hasPrev
                      ? "text-primary hover:bg-primary/10 rounded p-1.5"
                      : "text-muted-foreground opacity-40 pointer-events-none rounded p-1.5"
                  }
                  aria-disabled={!hasPrev}
                  title={hasPrev ? "Previous block (←, Shift+← for 100 back)" : "First block"}
                >
                  <ArrowLeftFromLine size={20} />
                </a>
                <a
                  href={roundHref(`/block/${numId + 1}/transactions`)}
                  onClick={(e) => {
                    e.preventDefault();
                    goToNext();
                  }}
                  className="text-primary hover:bg-primary/10 rounded p-1.5"
                  title="Next block (→, Shift+→ for 100 ahead)"
                >
                  <ArrowRightFromLine size={20} />
                </a>
              </div>
            </RecordPageHeader>

            {isLoading || !blockInstance ? (
              <LoadingTile />
            ) : (
              <div className="mt-6">
                <div className="rounded-lg p-5 pt-2.5 bg-background-card">
                  <div className="grid grid-cols-12 gap-4">
                    <div className="col-span-12 sm:col-span-6">
                      <div className="mt-2.5">
                        <div className="text-muted-foreground">
                          Total transactions: {blockInstance.getTransactionsCount()}
                        </div>
                        {blockInstance.getTransactionsCount() > 0 ? (
                          <div className="flex gap-2 mt-2.5 flex-wrap">
                            {txnTypesList.map((type) => {
                              const [shortName, longName] = txnTypeMap[type] ?? [type, type];
                              return (
                                <TooltipProvider key={type}>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <span className="text-xs border border-primary text-primary rounded px-3 py-1 cursor-default">
                                        {txnTypes[type]} {shortName}
                                      </span>
                                    </TooltipTrigger>
                                    <TooltipContent className="bg-black text-white border-border">
                                      <p>This block has {txnTypes[type]} {longName} transactions</p>
                                    </TooltipContent>
                                  </Tooltip>
                                </TooltipProvider>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <div className="col-span-12 sm:col-span-6">
                      <div className="mt-2.5">
                        <div className="text-muted-foreground inline-flex items-center gap-1">
                          Timestamp <DateSwitcher />
                        </div>
                        <div className="mt-2.5">
                          <MultiDateViewer timestamp={blockInstance.getTimestamp()} variant="value" />
                        </div>
                      </div>
                    </div>

                    {proposer ? (
                      <div className="col-span-12 sm:col-span-6">
                        <div className="mt-2.5">
                          <div className="text-muted-foreground">Proposer</div>
                          <div className="mt-2.5 text-[13px] break-words overflow-hidden">
                            <LinkToAccount
                              copySize="m"
                              subPage="validator"
                              address={proposer}
                            />
                          </div>
                        </div>
                      </div>
                    ) : null}

                    <div className="col-span-12 sm:col-span-6">
                      <div className="mt-2.5">
                        <div className="text-muted-foreground">Hash</div>
                        <div className="mt-2.5 text-[13px] text-foreground flex items-center min-w-0">
                          <span className="truncate">{blockHash ?? ""}</span>
                          {blockHash ? <Copyable value={blockHash} /> : null}
                        </div>
                      </div>
                    </div>

                    {size ? (
                      <div className="col-span-12 sm:col-span-6">
                        <div className="mt-2.5">
                          <div className="flex items-center gap-2 text-muted-foreground">
                            <span>Size</span>
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="cursor-default inline-flex shrink-0">
                                    <Info size={15} />
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent className="bg-black text-white border-border max-w-xs">
                                  <p>
                                    {sizeApprox ? "About " : ""}
                                    {size.bytes.toLocaleString()} of {size.limit.toLocaleString()} bytes
                                    (MaxTxnBytesPerBlock). Counts each transaction's encoded size in the
                                    block, as go-algorand does when filling it; the header isn't counted.
                                  </p>
                                  {size.check === "match" ? (
                                    <p className="mt-1">Consistent with the load recorded in the block header (±5 bytes).</p>
                                  ) : null}
                                  {size.uncertain > 0 ? (
                                    <p className="mt-1">
                                      Could be up to {size.uncertain} bytes more: some access-list references to
                                      the sender can be encoded two ways, and the indexer doesn't say which.
                                    </p>
                                  ) : null}
                                  {size.check === "load" ? (
                                    <p className="mt-1">
                                      Taken from the load recorded in the block header (to within ~5 bytes):
                                      this block has transaction data the byte count doesn't recognize.
                                    </p>
                                  ) : null}
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          </div>
                          <div className="mt-2.5 text-foreground">
                            {sizeApprox ? "~" : ""}
                            {formatBytes(size.bytes)}
                            <span className="text-muted-foreground"> · {formatFill(size.fill)} full</span>
                          </div>
                        </div>
                      </div>
                    ) : null}

                    <div className="col-span-12 sm:col-span-6">
                      <BlockProtocol protocol={blockInstance.getUpgradeState().currentProtocol} />
                    </div>
                  </div>
                </div>

                {bonus ? (
                  <div className="mt-6 rounded-lg p-5 pt-2.5 bg-background-card">
                    <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
                      <div className="mt-2.5">
                        <div className="text-muted-foreground">Block Reward</div>
                        <div className="mt-2.5 group inline-flex items-center gap-1">
                          <AlgoIcon />
                          <NumberFormat value={microalgosToAlgos(blockInstance.getProposerPayout())} displayType="text" thousandSeparator={true} />
                          <Copyable className="opacity-60 group-hover:opacity-100" value={microalgosToAlgos(blockInstance.getProposerPayout())} />
                        </div>
                      </div>
                      <div className="mt-2.5">
                        <div className="text-muted-foreground">Block Bonus</div>
                        <div className="mt-2.5 group inline-flex items-center gap-1">
                          <AlgoIcon />
                          <NumberFormat value={microalgosToAlgos(bonus)} displayType="text" thousandSeparator={true} />
                          <Copyable className="opacity-60 group-hover:opacity-100" value={microalgosToAlgos(bonus)} />
                        </div>
                      </div>
                      <div className="mt-2.5">
                        <div className="text-muted-foreground">Block Fees</div>
                        <div className="mt-2.5 group inline-flex items-center gap-1">
                          <AlgoIcon />
                          <NumberFormat value={microalgosToAlgos(blockInstance.getFeesCollected())} displayType="text" thousandSeparator={true} />
                          <Copyable className="opacity-60 group-hover:opacity-100" value={microalgosToAlgos(blockInstance.getFeesCollected())} />
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}

                {suspendedAccounts.length > 0 ? (
                  <div className="mt-6 rounded-lg p-5 pt-2.5 bg-background-card">
                    <div className="mt-2.5">
                      <div className="flex items-center gap-2 text-muted-foreground">
                        <span>Suspended Validators</span>
                        <TooltipProvider>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="cursor-default inline-flex shrink-0">
                                <Info size={15} />
                              </span>
                            </TooltipTrigger>
                            <TooltipContent className="bg-black text-white border-border">
                              <p>Account suspended from consensus for non-participation</p>
                            </TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      </div>
                      {suspendedAccounts.map((acct) => (
                        <div key={`sus-${acct}`} className="mt-2.5 text-[13px] break-words overflow-hidden">
                          <LinkToAccount
                            copySize="m"
                            subPage="validator"
                            address={acct}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <BlockUpgradeCard block={blockInstance} />

                <div className="mt-6">
                  <TabsUnderline
                    value="transactions"
                    tabs={[
                      { name: "Transactions", value: "transactions", onClick: () => navigate("/block/" + id + "/transactions") },
                    ]}
                  />

                  <Suspense fallback={<LoadingTile />}>
                    <Outlet />
                  </Suspense>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default Block;
