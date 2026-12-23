'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ActiveSymbol, DerivWS, Tick } from '@deriv/core';
import { StaysBetweenSignalTracker, type StaysBetweenSignal } from '@/lib/stays-between-signal';

export type ChannelWidthMode = 'wide' | 'medium';

export interface StaysBetweenStats {
  totalTrades: number;
  wins: number;
  losses: number;
  netProfit: number;
}

interface BarrierLimit {
  maxOffset: number;
  precision: number;
}

interface RangeContract {
  duration: number;
  durationUnit: 's' | 'm';
  highBarrier: BarrierLimit;
  lowBarrier: BarrierLimit;
}

interface StaysBetweenBotParams {
  ws: DerivWS | null;
  isConnected: boolean;
  isAuthenticated: boolean;
  activeSymbol: ActiveSymbol | null;
}

interface OpenContract {
  contractId: number;
  expiresAt: number;
  remainingSeconds: number;
}

interface StaysBetweenBot {
  channelWidthMode: ChannelWidthMode;
  setChannelWidthMode: (mode: ChannelWidthMode) => void;
  stake: string;
  setStake: (stake: string) => void;
  takeProfit: string;
  setTakeProfit: (value: string) => void;
  stopLoss: string;
  setStopLoss: (value: string) => void;
  isActive: boolean;
  toggleActive: () => void;
  isBuying: boolean;
  error: string | null;
  status: string;
  signal: StaysBetweenSignal;
  lowBarrier: number | null;
  highBarrier: number | null;
  openContract: OpenContract | null;
  stats: StaysBetweenStats;
  resetStats: () => void;
  isReady: boolean;
}

interface ContractMetadataResponse {
  contracts_for?: { available?: unknown[] };
}

interface TicksHistoryResponse {
  history?: { prices?: number[]; times?: number[] };
}

interface ProposalResponse {
  proposal?: { id?: string };
}

interface BuyResponse {
  buy?: { contract_id?: number };
}

interface OpenContractResponse {
  proposal_open_contract?: {
    status?: string;
    profit?: number | string;
    payout?: number | string;
    bid_price?: number | string;
    buy_price?: number | string;
    current_spot?: number | string;
    high_barrier?: number | string;
    low_barrier?: number | string;
    is_valid_to_sell?: number | boolean;
    date_expiry?: number;
    is_expired?: number;
    is_sold?: number | boolean;
    contract_id?: number;
  };
}

const MIN_STAKE = 0.35;
const INITIAL_SIGNAL: StaysBetweenSignal = {
  atr10: 0,
  baselineAtr100: 0,
  compressionPct: 0,
  recentMaxShock: 0,
  expectedRange2m: 0,
  eligible: false,
  ready: false,
};
const CONTRACT_CACHE = new Map<string, Promise<RangeContract>>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function roundStake(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function parseBarrierLimit(value: unknown, sign: '+' | '-'): BarrierLimit | null {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^([+-])(\d+(?:\.\d+)?)$/);
  if (!match || match[1] !== sign) return null;

  const maxOffset = Number(match[2]);
  if (!Number.isFinite(maxOffset) || maxOffset <= 0) return null;
  return { maxOffset, precision: decimalPlaces(maxOffset) };
}

function parseDuration(value: unknown): { seconds: number; duration: number; unit: 's' | 'm' } | null {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d+)\s*(s|m)$/i);
  if (!match) return null;

  const duration = Number(match[1]);
  const unit = match[2].toLowerCase() as 's' | 'm';
  return {
    seconds: duration * (unit === 'm' ? 60 : 1),
    duration,
    unit,
  };
}

function parseRangeContract(value: unknown): RangeContract | null {
  if (!isRecord(value) || value.contract_type !== 'RANGE') return null;
  const minimum = parseDuration(value.min_contract_duration);
  if (!minimum || minimum.seconds !== 120) return null;

  const highBarrier = parseBarrierLimit(value.high_barrier, '+');
  const lowBarrier = parseBarrierLimit(value.low_barrier, '-');
  if (!highBarrier || !lowBarrier) return null;

  return {
    duration: minimum.duration,
    durationUnit: minimum.unit,
    highBarrier,
    lowBarrier,
  };
}

function fetchRangeContract(ws: DerivWS, symbol: string): Promise<RangeContract> {
  const cached = CONTRACT_CACHE.get(symbol);
  if (cached) return cached;

  const request = ws.send<ContractMetadataResponse>({ contracts_for: symbol })
    .then((response) => {
      const ranges = response.contracts_for?.available
        ?.filter((item) => isRecord(item) && item.contract_type === 'RANGE') ?? [];
      if (ranges.length === 0) {
        throw new Error(
          `Symbol ${symbol} does not offer Stays Between (RANGE) on Deriv — switch the top-left symbol to Volatility 100 Index (R_100), R_75, R_50, R_25, or R_10.`
        );
      }

      const twoMinuteRange = ranges
        .map(parseRangeContract)
        .find((item): item is RangeContract => item !== null);
      if (!twoMinuteRange) {
        const hasTwoMinuteRange = ranges.some((item) =>
          isRecord(item) && parseDuration(item.min_contract_duration)?.seconds === 120
        );
        if (!hasTwoMinuteRange) {
          throw new Error(`Symbol ${symbol} offers Stays Between (RANGE), but not at the required 2-minute duration on Deriv.`);
        }
        throw new Error(`Deriv did not advertise usable relative RANGE barriers for ${symbol}.`);
      }
      return twoMinuteRange;
    })
    .catch((error: unknown) => {
      CONTRACT_CACHE.delete(symbol);
      throw error;
    });

  CONTRACT_CACHE.set(symbol, request);
  return request;
}

function decimalPlaces(value: number): number {
  const text = String(value);
  return text.includes('.') ? text.length - text.indexOf('.') - 1 : 0;
}

function formatBarrier(value: number, precision: number): number {
  const digits = Math.max(0, Math.min(10, precision));
  return Number(value.toFixed(digits));
}

function clampRelativeOffset(value: number, limit: BarrierLimit): number | null {
  const digits = Math.max(0, Math.min(10, limit.precision));
  const scale = 10 ** digits;
  const maxTicks = Math.round(limit.maxOffset * scale) - 1;
  if (maxTicks < 1) return null;
  const requestedTicks = Math.floor(value * scale + 1e-9);
  return Math.max(1, Math.min(maxTicks, requestedTicks)) / scale;
}

function getChannel(
  price: number,
  expectedRange2m: number,
  mode: ChannelWidthMode,
  contract: RangeContract,
  precision: number
): { low: number; high: number; relativeLow: string; relativeHigh: string } | null {
  if (!Number.isFinite(price) || expectedRange2m <= 0) return null;
  const requestedOffset = expectedRange2m * (mode === 'wide' ? 1.65 : 2.0);
  const highOffset = clampRelativeOffset(requestedOffset, contract.highBarrier);
  const lowOffset = clampRelativeOffset(requestedOffset, contract.lowBarrier);
  if (highOffset === null || lowOffset === null) return null;
  const high = formatBarrier(price + highOffset, precision);
  const low = formatBarrier(price - lowOffset, precision);
  if (low >= price || high <= price || low >= high) return null;
  return {
    low,
    high,
    relativeLow: `-${lowOffset.toFixed(contract.lowBarrier.precision)}`,
    relativeHigh: `+${highOffset.toFixed(contract.highBarrier.precision)}`,
  };
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The Stays Between request failed.';
}

export function useStaysBetweenBot({
  ws,
  isConnected,
  isAuthenticated,
  activeSymbol,
}: StaysBetweenBotParams): StaysBetweenBot {
  const [channelWidthMode, setChannelWidthMode] = useState<ChannelWidthMode>('wide');
  const [stake, setStake] = useState('1.00');
  const [takeProfit, setTakeProfit] = useState('10');
  const [stopLoss, setStopLoss] = useState('10');
  const [isActive, setIsActive] = useState(false);
  const [isBuying, setIsBuying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('Train the signal, then start ATM.');
  const [signal, setSignal] = useState(INITIAL_SIGNAL);
  const [contract, setContract] = useState<RangeContract | null>(null);
  const [price, setPrice] = useState<number | null>(null);
  const [precision, setPrecision] = useState(2);
  const [openContract, setOpenContract] = useState<OpenContract | null>(null);
  const [stats, setStats] = useState<StaysBetweenStats>({
    totalTrades: 0,
    wins: 0,
    losses: 0,
    netProfit: 0,
  });
  const trackerRef = useRef<StaysBetweenSignalTracker | null>(null);
  const readyRef = useRef(false);
  const latestEpochRef = useRef(0);
  const latestQuoteRef = useRef<number | null>(null);
  const isActiveRef = useRef(false);
  const tradeInProgressRef = useRef(false);
  const sellInFlightRef = useRef(false);
  const lastSettlementRef = useRef(0);
  const openContractRef = useRef<OpenContract | null>(null);
  const cleanupSettlementRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cleanupSettlementRef.current?.();
      cleanupSettlementRef.current = null;
    };
  }, []);

  useEffect(() => {
    isActiveRef.current = isActive;
  }, [isActive]);

  useEffect(() => {
    openContractRef.current = openContract;
  }, [openContract]);

  useEffect(() => {
    if (!ws || !isConnected || !activeSymbol) return;
    const symbol = activeSymbol.underlying_symbol;
    let disposed = false;
    const queuedTicks: Tick[] = [];
    const tracker = new StaysBetweenSignalTracker();
    trackerRef.current = tracker;
    readyRef.current = false;
    latestEpochRef.current = 0;
    latestQuoteRef.current = null;
    setSignal(INITIAL_SIGNAL);
    setContract(null);
    setPrice(null);
    setPrecision(Math.max(0, activeSymbol.pip_size >= 1 ? 0 : decimalPlaces(activeSymbol.pip_size)));
    setError(null);
    setStatus('Loading RANGE rules and training the signal…');

    const updateSignal = (tick: Tick) => {
      if (tick.symbol !== symbol || !Number.isFinite(tick.quote) ||
          tick.epoch < latestEpochRef.current ||
          (tick.epoch === latestEpochRef.current && tick.quote === latestQuoteRef.current)) return;
      latestEpochRef.current = tick.epoch;
      latestQuoteRef.current = tick.quote;
      setPrice(tick.quote);
      setSignal(tracker.update(tick.quote, symbol));
    };

    const stopListening = ws.onMessage((data) => {
      const tick = data.tick as Tick | undefined;
      if (!tick || tick.symbol !== symbol) return;
      if (!readyRef.current) queuedTicks.push(tick);
      else updateSignal(tick);
    });

    void Promise.all([
      ws.send<TicksHistoryResponse>({
        ticks_history: symbol,
        count: 150,
        end: 'latest',
        style: 'ticks',
      }),
      fetchRangeContract(ws, symbol),
    ]).then(([history, rangeContract]) => {
      if (disposed) return;
      let trainedSignal = INITIAL_SIGNAL;
      for (const historicalPrice of history.history?.prices ?? []) {
        trainedSignal = tracker.update(historicalPrice, symbol);
      }
      setSignal(trainedSignal);
      const historyTimes = history.history?.times ?? [];
      latestEpochRef.current = historyTimes[historyTimes.length - 1] ?? 0;
      const historicalPrices = history.history?.prices ?? [];
      const lastHistoricalPrice = historicalPrices[historicalPrices.length - 1];
      if (lastHistoricalPrice !== undefined) {
        latestQuoteRef.current = lastHistoricalPrice;
        setPrice(lastHistoricalPrice);
      }
      setContract(rangeContract);
      setStatus('Signal trained. ATM is ready.');
      readyRef.current = true;
      queuedTicks.sort((left, right) => left.epoch - right.epoch).forEach(updateSignal);
    }).catch((loadError: unknown) => {
      if (disposed) return;
      const message = getErrorMessage(loadError);
      setError(message);
      setStatus(message);
      console.error('[useStaysBetweenBot] failed to initialize', loadError);
    });

    return () => {
      disposed = true;
      readyRef.current = false;
      stopListening();
    };
  }, [ws, isConnected, activeSymbol]);

  useEffect(() => {
    if (!ws || !isConnected || !isActive || !isAuthenticated) return;
    let disposed = false;
    let unsubscribe = () => {};
    ws.subscribe({ balance: 1, subscribe: 1 }, () => {}).then((subscription) => {
      if (disposed) {
        void subscription.unsubscribe();
        return;
      }
      unsubscribe = subscription.unsubscribe;
    }).catch((balanceError: unknown) => {
      if (disposed) return;
      const message = getErrorMessage(balanceError);
      setError(message);
      console.error('[useStaysBetweenBot] balance subscription failed', balanceError);
    });

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [ws, isConnected, isActive, isAuthenticated]);

  useEffect(() => {
    if (!openContract) return;
    const updateCountdown = () => {
      setOpenContract((current) => current
        ? { ...current, remainingSeconds: Math.max(0, Math.ceil((current.expiresAt - Date.now()) / 1000)) }
        : current);
    };
    updateCountdown();
    const interval = setInterval(updateCountdown, 1000);
    return () => clearInterval(interval);
  }, [openContract?.contractId]);

  const channel = contract && price !== null
    ? getChannel(price, signal.expectedRange2m, channelWidthMode, contract, precision)
    : null;
  const isReady = !!ws && isConnected && isAuthenticated && !!activeSymbol &&
    readyRef.current && signal.ready && !!contract && !!channel;

  const toggleActive = useCallback(() => {
    setIsActive((previous) => {
      const next = !previous;
      isActiveRef.current = next;
      if (next) {
        setError(null);
        setStatus('ATM armed. Waiting for calm compression.');
      } else {
        setStatus(openContractRef.current
          ? 'Stop requested. Managing the open contract to settlement.'
          : 'ATM stopped.');
      }
      return next;
    });
  }, []);

  const finishTrade = useCallback((
    poc: NonNullable<OpenContractResponse['proposal_open_contract']>,
    earlySaleRequested: boolean
  ) => {
    const settled = poc.status === 'won' || poc.status === 'lost' ||
      !!poc.is_expired || !!poc.is_sold;
    if (!settled) return false;

    const realizedProfit = finiteNumber(poc.profit);
    if (realizedProfit === undefined) {
      setError('The settled contract did not include a realized profit value.');
      setStatus('Settlement data was incomplete; ATM stopped.');
      setIsActive(false);
      isActiveRef.current = false;
    } else {
      const payout = poc.status === 'lost' ? 0 : finiteNumber(poc.payout) ?? 0;
      setStats((current) => ({
        totalTrades: current.totalTrades + 1,
        wins: current.wins + (realizedProfit > 0 ? 1 : 0),
        losses: current.losses + (realizedProfit < 0 ? 1 : 0),
        netProfit: current.netProfit + realizedProfit,
      }));
      setStatus(earlySaleRequested && realizedProfit > 0
        ? `Early profit locked: +$${realizedProfit.toFixed(2)} (sold before 2m expiry) — next round in 2.5s.`
        : `${realizedProfit > 0 ? 'Won' : 'Lost'} — payout ${payout.toFixed(2)} USD, P&L ${realizedProfit >= 0 ? '+' : ''}${realizedProfit.toFixed(2)} USD.`);
    }

    lastSettlementRef.current = Date.now();
    setOpenContract(null);
    openContractRef.current = null;
    tradeInProgressRef.current = false;
    sellInFlightRef.current = false;
    cleanupSettlementRef.current?.();
    cleanupSettlementRef.current = null;
    return true;
  }, []);

  useEffect(() => {
    if (!isActive) return;
    const takeProfitValue = Number(takeProfit);
    const stopLossValue = Number(stopLoss);
    if (!Number.isFinite(takeProfitValue) || !Number.isFinite(stopLossValue)) return;
    if (stats.netProfit >= takeProfitValue || stats.netProfit <= -stopLossValue) {
      setIsActive(false);
      isActiveRef.current = false;
      setStatus(stats.netProfit >= takeProfitValue
        ? 'Take Profit reached. ATM stopped.'
        : 'Stop Loss reached. ATM stopped.');
    }
  }, [isActive, takeProfit, stopLoss, stats.netProfit]);

  useEffect(() => {
    if (!isActive || !isReady || !signal.eligible || !channel || price === null ||
        !ws || !activeSymbol || tradeInProgressRef.current) return;
    if (Date.now() - lastSettlementRef.current < 2500) return;

    const stakeValue = Number(stake);
    const takeProfitValue = Number(takeProfit);
    const stopLossValue = Number(stopLoss);
    if (!Number.isFinite(stakeValue) || stakeValue < MIN_STAKE) {
      setError('Stake must be at least $0.35.');
      return;
    }
    if (!Number.isFinite(takeProfitValue) || takeProfitValue <= 0 ||
        !Number.isFinite(stopLossValue) || stopLossValue <= 0) {
      setError('Take Profit and Stop Loss must be greater than zero.');
      return;
    }
    tradeInProgressRef.current = true;
    sellInFlightRef.current = false;
    setIsBuying(true);
    setError(null);
    setStatus('Calm compression confirmed. Requesting a RANGE proposal…');
    let watchdog: ReturnType<typeof setTimeout> | null = null;
    let unsubscribe = () => {};
    let settled = false;
    let boughtContractId: number | null = null;
    let earlySaleRequested = false;

    const cleanup = () => {
      if (watchdog) clearTimeout(watchdog);
      unsubscribe();
    };
    cleanupSettlementRef.current = cleanup;

    const fail = (tradeError: unknown) => {
      if (settled || !mountedRef.current) return;
      setError(getErrorMessage(tradeError));
      setStatus('Trade could not be completed. ATM stopped.');
      setIsActive(false);
      isActiveRef.current = false;
      if (boughtContractId !== null) {
        setStatus('RANGE contract is open, but settlement tracking failed. The safety watchdog remains active.');
        return;
      }
      settled = true;
      cleanup();
      cleanupSettlementRef.current = null;
      setOpenContract(null);
      openContractRef.current = null;
      tradeInProgressRef.current = false;
      console.error('[useStaysBetweenBot] trade failed', tradeError);
    };

    const onSettlement = (response: Record<string, unknown>) => {
      const poc = (response as unknown as OpenContractResponse).proposal_open_contract;
      if (!poc) return;
      if (poc.date_expiry) {
        const nextOpenContract = {
          contractId: poc.contract_id ?? openContractRef.current?.contractId ?? 0,
          expiresAt: poc.date_expiry * 1000,
          remainingSeconds: Math.max(0, Math.ceil((poc.date_expiry * 1000 - Date.now()) / 1000)),
        };
        setOpenContract(nextOpenContract);
        openContractRef.current = nextOpenContract;
      }
      if (
        !settled &&
        poc.status === 'open' &&
        !poc.is_sold &&
        boughtContractId !== null &&
        poc.contract_id === boughtContractId
      ) {
        const buyPrice = finiteNumber(poc.buy_price) ?? stakeValue;
        const bidPrice = finiteNumber(poc.bid_price);
        const liveProfit = bidPrice === undefined ? undefined : roundStake(bidPrice - buyPrice);
        const canSell = poc.is_valid_to_sell === 1 || poc.is_valid_to_sell === true;
        const lockTarget = Math.max(0.05, roundStake(stakeValue * 0.08));
        const remainingSeconds = poc.date_expiry
          ? Math.max(0, Math.ceil((poc.date_expiry * 1000 - Date.now()) / 1000))
          : openContractRef.current?.remainingSeconds ?? 0;
        const liveProfitLabel = liveProfit === undefined
          ? 'unavailable'
          : `${liveProfit >= 0 ? '+' : '-'}$${Math.abs(liveProfit).toFixed(2)}`;
        setStatus(
          `Open RANGE (${remainingSeconds}s left) • Live P&L: ${liveProfitLabel} / Lock Target: +$${lockTarget.toFixed(2)}`
        );
        const profitLock = liveProfit !== undefined && liveProfit >= lockTarget;
        const currentSpot = finiteNumber(poc.current_spot);
        const highBarrier = finiteNumber(poc.high_barrier);
        const lowBarrier = finiteNumber(poc.low_barrier);
        const barrierWidth = highBarrier !== undefined && lowBarrier !== undefined
          ? highBarrier - lowBarrier
          : 0;
        const barrierDanger = liveProfit !== undefined &&
          liveProfit >= 0.02 &&
          currentSpot !== undefined &&
          highBarrier !== undefined &&
          lowBarrier !== undefined &&
          barrierWidth > 0 &&
          (currentSpot >= highBarrier - barrierWidth * 0.25 ||
            currentSpot <= lowBarrier + barrierWidth * 0.25);

        if (canSell && (profitLock || barrierDanger) && !sellInFlightRef.current) {
          sellInFlightRef.current = true;
          earlySaleRequested = true;
          void ws.send({ sell: boughtContractId, price: 0 }).catch((sellError: unknown) => {
            if (settled) return;
            sellInFlightRef.current = false;
            earlySaleRequested = false;
            setError(getErrorMessage(sellError));
            setStatus('Early RANGE exit failed; continuing to manage the open contract.');
            console.error('[useStaysBetweenBot] early sell failed', sellError);
          });
        }
      }
      if (!settled && finishTrade(poc, earlySaleRequested)) {
        settled = true;
      }
    };

    void (async () => {
      try {
        const proposalResponse = await ws.send<ProposalResponse>({
          proposal: 1,
          amount: stakeValue,
          basis: 'stake',
          contract_type: 'RANGE',
          currency: 'USD',
          duration: contract!.duration,
          duration_unit: contract!.durationUnit,
          barrier: channel.relativeHigh,
          barrier2: channel.relativeLow,
          underlying_symbol: activeSymbol.underlying_symbol,
        });
        if (!mountedRef.current || !isActiveRef.current) {
          tradeInProgressRef.current = false;
          if (mountedRef.current) setIsBuying(false);
          return;
        }
        if (!proposalResponse.proposal?.id) throw new Error('Deriv returned an empty RANGE proposal.');

        const buyResponse = await ws.send<BuyResponse>({
          buy: proposalResponse.proposal.id,
          price: stakeValue,
        });
        const contractId = buyResponse.buy?.contract_id;
        if (!contractId) throw new Error('Deriv returned an empty RANGE contract ID.');
        boughtContractId = contractId;
        if (!mountedRef.current) return;
        setStatus('RANGE contract open. Managing the 2-minute settlement…');
        const estimatedExpiry = Date.now() + 120_000;
        const initialContract = {
          contractId,
          expiresAt: estimatedExpiry,
          remainingSeconds: 120,
        };
        setOpenContract(initialContract);
        openContractRef.current = initialContract;
        watchdog = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          cleanupSettlementRef.current = null;
          setError('The RANGE contract did not settle within the 150-second safety window.');
          setStatus('Settlement watchdog reached. ATM stopped.');
          setIsActive(false);
          isActiveRef.current = false;
          setOpenContract(null);
          openContractRef.current = null;
          tradeInProgressRef.current = false;
        }, 150_000);

        const subscription = await ws.subscribe({
          proposal_open_contract: 1,
          contract_id: contractId,
          subscribe: 1,
        }, onSettlement);
        if (settled || !mountedRef.current) {
          void subscription.unsubscribe();
          return;
        }
        unsubscribe = subscription.unsubscribe;
      } catch (tradeError) {
        fail(tradeError);
      } finally {
        if (mountedRef.current) setIsBuying(false);
      }
    })();
  }, [
    isActive,
    isReady,
    signal,
    channel?.high,
    channel?.low,
    price,
    ws,
    activeSymbol,
    stake,
    takeProfit,
    stopLoss,
    stats.netProfit,
    contract,
    finishTrade,
  ]);

  const resetStats = useCallback(() => {
    setStats({ totalTrades: 0, wins: 0, losses: 0, netProfit: 0 });
    setError(null);
  }, []);

  return {
    channelWidthMode,
    setChannelWidthMode,
    stake,
    setStake,
    takeProfit,
    setTakeProfit,
    stopLoss,
    setStopLoss,
    isActive,
    toggleActive,
    isBuying,
    error,
    status,
    signal,
    lowBarrier: channel?.low ?? null,
    highBarrier: channel?.high ?? null,
    openContract,
    stats,
    resetStats,
    isReady,
  };
}
