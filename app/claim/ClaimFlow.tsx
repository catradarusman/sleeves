"use client";

import { useRef, useState } from "react";
import {
  useAccount,
  useCapabilities,
  useConfig,
  useReadContracts,
  useSendCalls,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import { waitForCallsStatus } from "wagmi/actions";
import {
  decodeEventLog,
  encodeFunctionData,
  formatEther,
  WaitForCallsStatusTimeoutError,
  WaitForTransactionReceiptTimeoutError,
  type Log,
} from "viem";
import ConnectButton from "@/components/ConnectButton";
import PressFlow, { toUserError } from "@/app/press/[tokenId]/PressFlow";
import {
  CHAINLINK_FEED_ABI,
  ERC721_ABI,
  MINTER_ABI,
  SEQUENCE_SUPPLY_ABI,
  SLEEVES_CONTRACT_ADDRESS,
  SLEEVES_SOUND_ABI,
  SOUND_CONTRACT_ADDRESS,
} from "@/lib/contracts";
import { ETH_USD_FEED, MINTER_CONTRACT, TOTAL_SECONDS } from "@/constants";
import { getClient } from "@/lib/sleeves";

const CHAIN_ID = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? 8453);
const publicClient = getClient();

type Step = "idle" | "start" | "batch" | "tx1" | "tx2" | "error";

// The Sleeve minted to `to` in these logs, from the collection's Transfer event.
function mintedTokenId(logs: Log[], to: string): number | null {
  for (const log of logs) {
    if (log.address.toLowerCase() !== SLEEVES_CONTRACT_ADDRESS.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: ERC721_ABI, data: log.data, topics: log.topics });
      if (ev.eventName === "Transfer" && BigInt(ev.args.from) === 0n && ev.args.to.toLowerCase() === to.toLowerCase()) {
        return Number(ev.args.tokenId);
      }
    } catch {
      // not a Transfer from the collection
    }
  }
  return null;
}

// RPC nodes can lag a block behind the wallet. Wait until the press is readable,
// so the seal step never offers a second press of the same sleeve.
async function waitUntilPressed(tokenId: number) {
  for (let i = 0; i < 15; i++) {
    const pressed = await publicClient.readContract({
      address: SOUND_CONTRACT_ADDRESS,
      abi: SLEEVES_SOUND_ABI,
      functionName: "isPressed",
      args: [BigInt(tokenId)],
    });
    if (pressed) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

export default function ClaimFlow() {
  const config = useConfig();
  const { address, chainId } = useAccount();
  const { switchChain, isPending: switching } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendCallsAsync } = useSendCalls();
  const { data: capabilities } = useCapabilities({ query: { enabled: !!address } });

  const [step, setStep] = useState<Step>("idle");
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [checked, setChecked] = useState(false);
  const [claimedId, setClaimedId] = useState<number | null>(null);
  const [pressed, setPressed] = useState(false);
  // One claim at a time: a second click before the first render would buy two sleeves.
  const claiming = useRef(false);

  const { data: reads, refetch } = useReadContracts({
    contracts: [
      { address: MINTER_CONTRACT!, abi: MINTER_ABI, functionName: "PRICE", chainId: CHAIN_ID },
      { address: SLEEVES_CONTRACT_ADDRESS, abi: SEQUENCE_SUPPLY_ABI, functionName: "supply", chainId: CHAIN_ID },
      // The feed lives on Base mainnet only.
      { address: ETH_USD_FEED, abi: CHAINLINK_FEED_ABI, functionName: "latestRoundData", chainId: 8453 },
    ],
  });
  const price = reads?.[0].result as bigint | undefined;
  const supply = reads?.[1].result as bigint | undefined;
  const ethUsd = reads?.[2].result?.[1] as bigint | undefined;

  // EIP-5792: "supported" runs atomically now, "ready" after an account upgrade the wallet handles.
  const atomic = capabilities?.[CHAIN_ID]?.atomic?.status;
  const canBatch = atomic === "supported" || atomic === "ready";

  const busy = step === "start" || step === "batch" || step === "tx1" || step === "tx2";
  const left = supply === undefined ? undefined : TOTAL_SECONDS - Number(supply);

  async function claimBatch(value: bigint, nextId: number) {
    setStep("batch");
    const { id } = await sendCallsAsync({
      chainId: CHAIN_ID,
      forceAtomic: true,
      calls: [
        { to: MINTER_CONTRACT!, value, data: encodeFunctionData({ abi: MINTER_ABI, functionName: "mint" }) },
        {
          to: SOUND_CONTRACT_ADDRESS,
          data: encodeFunctionData({ abi: SLEEVES_SOUND_ABI, functionName: "mintSound", args: [BigInt(nextId)] }),
        },
      ],
    });
    const result = await waitForCallsStatus(config, { id, timeout: 120_000 });
    if (result.status !== "success") {
      // Atomic: nothing landed. Another buyer most likely took `nextId` first.
      throw new Error("claim race");
    }
    const logs = (result.receipts ?? []).flatMap((r) => r.logs as Log[]);
    return mintedTokenId(logs, address!) ?? nextId;
  }

  async function claimTwoTx(value: bigint) {
    setStep("tx1");
    const hash1 = await writeContractAsync({
      chainId: CHAIN_ID,
      address: MINTER_CONTRACT!,
      abi: MINTER_ABI,
      functionName: "mint",
      value,
    });
    const receipt1 = await publicClient.waitForTransactionReceipt({ hash: hash1 });
    const tokenId = mintedTokenId(receipt1.logs, address!);
    if (tokenId === null) throw new Error("minted token not found in receipt");
    // From here the Sleeve is theirs. If the press fails, the seal page can still press it.
    setClaimedId(tokenId);

    setStep("tx2");
    const hash2 = await writeContractAsync({
      chainId: CHAIN_ID,
      address: SOUND_CONTRACT_ADDRESS,
      abi: SLEEVES_SOUND_ABI,
      functionName: "mintSound",
      args: [BigInt(tokenId)],
    });
    await publicClient.waitForTransactionReceipt({ hash: hash2 });
    return tokenId;
  }

  async function handleClaim() {
    if (!address || claiming.current) return;
    claiming.current = true;
    setStep("start");
    setError(null);
    try {
      // Fresh reads: the price is immutable, but supply moves with every buyer.
      const fresh = await refetch();
      const value = fresh.data?.[0].result as bigint | undefined;
      const minted = fresh.data?.[1].result as bigint | undefined;
      if (value === undefined || minted === undefined) throw new Error("base didn't answer");
      if (Number(minted) >= TOTAL_SECONDS) throw new Error("sold out");

      const tokenId = canBatch ? await claimBatch(value, Number(minted) + 1) : await claimTwoTx(value);
      await waitUntilPressed(tokenId);
      setClaimedId(tokenId);
      setPressed(true);
    } catch (err) {
      setStep("error");
      const msg = err instanceof Error ? err.message : "";
      // A timeout does not mean it failed: the claim can still land. Retrying would buy a second sleeve.
      const timedOut = err instanceof WaitForCallsStatusTimeoutError || err instanceof WaitForTransactionReceiptTimeoutError;
      setError(
        timedOut
          ? "base is slow to confirm. your claim may still go through. check your wallet's activity before you try again, or you may buy a second sleeve."
          : msg === "claim race"
          ? "another collector claimed at the same moment. nothing was minted. try again."
          : msg === "sold out"
            ? `all ${TOTAL_SECONDS} seconds are claimed.`
            : /wrong price|exceeds balance|insufficient funds/i.test(msg)
              ? "not enough ETH on base for the price and gas."
              : toUserError(err)
      );
    } finally {
      claiming.current = false;
    }
  }

  // ---------------------------------------------------------------- render

  // Beat 2. The press is mined; PressFlow owns the seal and its recovery.
  if (claimedId !== null && (pressed || step === "error")) {
    return (
      <div className="space-y-6">
        {error && <p className="text-body text-white/60 text-pretty">{error} your sleeve is yours. press it below.</p>}
        <PressFlow tokenId={claimedId} justClaimed={pressed} />
      </div>
    );
  }

  if (!address) {
    return (
      <div className="max-w-xs space-y-3">
        <p className="text-body text-white/60 text-pretty">connect your wallet to claim a second.</p>
        <ConnectButton variant="primary" />
      </div>
    );
  }

  if (chainId !== CHAIN_ID) {
    return (
      <div className="max-w-xs space-y-3">
        <p className="text-body text-white/60 text-pretty">your wallet is on another network. the sleeves live on base.</p>
        <button
          onClick={() => switchChain({ chainId: CHAIN_ID })}
          disabled={switching}
          className="inline-flex min-h-[40px] min-w-[140px] items-center justify-center rounded-md border border-paper px-6 text-body text-paper transition-[background-color,color,transform] duration-200 hover:bg-paper hover:text-[#111] active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {switching ? "switching…" : "switch to base"}
        </button>
      </div>
    );
  }

  if (price === undefined || left === undefined) {
    return <p className="text-body text-white/60">reading Base…</p>;
  }

  if (left <= 0) {
    return <p className="text-body text-white/60 text-pretty">all {TOTAL_SECONDS} seconds are claimed. 4′33″ is full.</p>;
  }

  const eth = formatEther(price);
  const usd = ethUsd !== undefined ? (Number(price * ethUsd) / 1e26).toFixed(2) : null;
  const priceLabel = `${eth} ETH${usd ? ` (~$${usd})` : ""}`;

  return (
    <div className="space-y-6 max-w-sm sm:max-w-md">
      <div>
        <p className="text-caption uppercase tracking-[0.28em] text-paper/60">claim a second</p>
        <p className="mt-1 text-[44px] sm:text-[52px] font-medium leading-[0.85] tracking-[-0.04em] tabular-nums text-paper">
          {left}
        </p>
        <p className="mt-2 text-caption text-paper/60 tabular-nums">of {TOTAL_SECONDS} seconds still silent</p>
      </div>

      {step === "idle" && !confirmed && (
        <>
          <p className="text-body text-white/60 text-pretty">
            claim a sleeve and press it in one act. the chain picks your second from the silent ones. you learn which
            second after it is yours. then you seal the sound it makes.
          </p>
          <button
            onClick={() => setConfirmed(true)}
            className="inline-flex min-h-[40px] min-w-[140px] items-center justify-center rounded-md border border-paper px-6 text-body text-paper transition-[background-color,color,transform] duration-200 hover:bg-paper hover:text-[#111] active:scale-[0.96]"
          >
            claim for {priceLabel} →
          </button>
          <p className="text-caption text-white/60">
            {canBatch
              ? "2 signatures. the first claims and presses. the second seals the sound."
              : "3 signatures. claim, press, then seal the sound."}
          </p>
        </>
      )}

      {step === "idle" && confirmed && (
        <div className="space-y-4">
          <p className="text-body text-white/60 text-pretty">
            {priceLabel}, plus gas. the sleeve is yours and the press is permanent. no preview. no undo.
          </p>
          <label className="flex min-h-[40px] items-center gap-3 cursor-pointer p-3 -mx-3 rounded-lg hover:bg-white/5 transition-colors">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              className="w-4 h-4 cursor-pointer appearance-none rounded-[2px] border border-white/40 checked:bg-white transition-colors flex-shrink-0"
            />
            <span className="text-body text-white/60">i understand, claim and press</span>
          </label>
          <div className="flex items-center gap-4">
            <button
              onClick={handleClaim}
              disabled={!checked || busy}
              className="inline-flex min-h-[40px] min-w-[140px] items-center justify-center rounded-md border border-white/40 px-6 text-body hover:border-white/70 transition-[border-color,opacity,transform] duration-200 active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed"
            >
              confirm and claim
            </button>
            <button
              onClick={() => {
                setConfirmed(false);
                setChecked(false);
              }}
              className="inline-flex min-h-[40px] items-center rounded text-body text-white/60 hover:text-white/90 transition-colors"
            >
              go back
            </button>
          </div>
        </div>
      )}

      {busy && (
        <div role="status" className="space-y-2">
          <div className="flex items-baseline gap-1.5">
            <p className="text-caption text-white/60 font-mono">
              {step === "start" && "reading base…"}
              {step === "batch" && "claiming and pressing…"}
              {step === "tx1" && "claiming a sleeve…"}
              {step === "tx2" && "pressing it…"}
            </p>
            <span className="text-caption text-white/60 font-mono" style={{ animation: "blink 1s step-end infinite" }}>
              _
            </span>
          </div>
          <p className="text-caption text-white/60 tabular-nums">
            {step === "start" ? " " : step === "batch" ? "1 of 2" : step === "tx1" ? "1 of 3" : "2 of 3"}
          </p>
        </div>
      )}

      {step === "error" && (
        <div className="space-y-3">
          <p className="text-body text-red-400 break-words">{error}</p>
          <button
            onClick={() => {
              setStep("idle");
              setError(null);
            }}
            className="inline-flex min-h-[40px] items-center rounded text-body text-white/60 hover:text-white/90 transition-colors"
          >
            try again
          </button>
        </div>
      )}
    </div>
  );
}
