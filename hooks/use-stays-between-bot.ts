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

interface BarrierContract {
  type: 'RANGE' | 'UPORDOWN';
  duration: number;
  durationUnit: 's' | 'm';
  highBarrier: BarrierLimit;
  lowBarrier: BarrierLimit;
}

interface Channel {
  low: number;
  high: number;
  relativeLow: string;
  relativeHigh: string;
  lowOffset: number;
  highOffset: number;
}

interface ContractRules {
  range: BarrierContract;
  upOrDown: BarrierContract | null;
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

interface TradeLeg {
  kind: 'RANGE' | 'UPORDOWN';
  stake: number;
  contractId: number;
  expiresAt: number;
  settled: boolean;
  profit?: number;
  payout?: number;
  bidPrice?: number;
  buyPrice?: number;
  canSell: boolean;
  sellRequested: boolean;
}

interface StaysBetweenBot {
  channelWidthMode: ChannelWidthMode;
  setChannelWidthMode: (mode: ChannelWidthMode) => void;
  hedgeEnabled: boolean;
  setHedgeEnabled: (enabled: boolean) => void;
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
  innerLowBarrier: number | null;
  innerHighBarrier: number | null;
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
  proposal?: { id?: string; payout?: number | string };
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
const MIN_HEDGE_STAKE = 0.70;
const INITIAL_SIGNAL: StaysBetweenSignal = {
  atr10: 0,
  baselineAtr100: 0,
  compressionPct: 0,
  recentMaxShock: 0,
  expectedRange2m: 0,
  eligible: false,
  ready: false,
};
const CONTRACT_CACHE = new Map<string, Promise<ContractRules>>();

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
  const precision = match[2].includes('.')
    ? match[2].length - match[2].indexOf('.') - 1
    : 0;
  return { maxOffset, precision };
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

function parseBarrierContract(value: unknown): BarrierContract | null {
  if (!isRecord(value) || (value.contract_type !== 'RANGE' && value.contract_type !== 'UPORDOWN')) return null;
  const minimum = parseDuration(value.min_contract_duration);
  if (!minimum || minimum.seconds !== 120) return null;

  const highBarrier = parseBarrierLimit(value.high_barrier, '+');
  const lowBarrier = parseBarrierLimit(value.low_barrier, '-');
  if (!highBarrier || !lowBarrier) return null;

  return {
    type: value.contract_type,
    duration: minimum.duration,
    durationUnit: minimum.unit,
    highBarrier,
    lowBarrier,
  };
}

function fetchContractRules(ws: DerivWS, symbol: string): Promise<ContractRules> {
  const cached = CONTRACT_CACHE.get(symbol);
  if (cached) return cached;

  const request = ws.send<ContractMetadataResponse>({ contracts_for: symbol })
    .then((response) => {
      const available = response.contracts_for?.available ?? [];
      const ranges = available.filter((item) => isRecord(item) && item.contract_type === 'RANGE');
      if (ranges.length === 0) {
        throw new Error(
          `Symbol ${symbol} does not offer Stays Between (RANGE) on Deriv — switch the top-left symbol to Volatility 100 Index (R_100), R_75, R_50, R_25, or R_10.`
        );
      }

      const twoMinuteRange = ranges
        .map(parseBarrierContract)
        .find((item): item is BarrierContract => item !== null);
      if (!twoMinuteRange) {
        const hasTwoMinuteRange = ranges.some((item) =>
          isRecord(item) && parseDuration(item.min_contract_duration)?.seconds === 120
        );
        if (!hasTwoMinuteRange) {
          throw new Error(`Symbol ${symbol} offers Stays Between (RANGE), but not at the required 2-minute duration on Deriv.`);
        }
        throw new Error(`Deriv did not advertise usable relative RANGE barriers for ${symbol}.`);
      }
      const upOrDowns = available.filter((item) => isRecord(item) && item.contract_type === 'UPORDOWN');
      const twoMinuteUpOrDown = upOrDowns
        .map(parseBarrierContract)
        .find((item): item is BarrierContract => item !== null) ?? null;
      return { range: twoMinuteRange, upOrDown: twoMinuteUpOrDown };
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

function clampInnerOffset(
  value: number,
  outerOffset: number,
  limit: BarrierLimit
): number | null {
  const digits = Math.max(0, Math.min(10, limit.precision));
  const scale = 10 ** digits;
  const maxLimitTicks = Math.round(limit.maxOffset * scale) - 1;
  const maxInsideTicks = Math.ceil(outerOffset * scale - 1e-9) - 1;
  const requestedTicks = Math.floor(value * scale + 1e-9);
  const ticks = Math.min(maxLimitTicks, maxInsideTicks, requestedTicks);
  return ticks < 1 ? null : ticks / scale;
}

function getChannel(
  price: number,
  expectedRange2m: number,
  mode: ChannelWidthMode,
  rangeContract: BarrierContract,
  upOrDownContract: BarrierContract | null,
  hedgeEnabled: boolean,
  precision: number
): { outer: Channel; inner: Channel | null } | null {
  if (!Number.isFinite(price) || expectedRange2m <= 0) return null;
  const requestedOffset = expectedRange2m * (mode === 'wide' ? 1.65 : 2.0);
  const highOffset = clampRelativeOffset(requestedOffset, rangeContract.highBarrier);
  const lowOffset = clampRelativeOffset(requestedOffset, rangeContract.lowBarrier);
  if (highOffset === null || lowOffset === null) return null;
  const high = formatBarrier(price + highOffset, precision);
  const low = formatBarrier(price - lowOffset, precision);
  if (low >= price || high <= price || low >= high) return null;
  const outer: Channel = {
    low,
    high,
    relativeLow: `-${lowOffset.toFixed(rangeContract.lowBarrier.precision)}`,
    relativeHigh: `+${highOffset.toFixed(rangeContract.highBarrier.precision)}`,
    lowOffset,
    highOffset,
  };
  if (!hedgeEnabled) return { outer, inner: null };
  if (!upOrDownContract) return null;

  const innerHighOffset = clampInnerOffset(highOffset * 0.75, highOffset, upOrDownContract.highBarrier);
  const innerLowOffset = clampInnerOffset(lowOffset * 0.75, lowOffset, upOrDownContract.lowBarrier);
  if (innerHighOffset === null || innerLowOffset === null) return null;

  const innerHigh = formatBarrier(price + innerHighOffset, precision);
  const innerLow = formatBarrier(price - innerLowOffset, precision);
  if (innerLow >= price || innerHigh <= price || innerLow <= low || innerHigh >= high) return null;
  return {
    outer,
    inner: {
      low: innerLow,
      high: innerHigh,
      relativeLow: `-${innerLowOffset.toFixed(upOrDownContract.lowBarrier.precision)}`,
      relativeHigh: `+${innerHighOffset.toFixed(upOrDownContract.highBarrier.precision)}`,
      lowOffset: innerLowOffset,
      highOffset: innerHighOffset,
    },
  };
}

function widenInnerChannel(
  price: number,
  outer: Channel,
  inner: Channel,
  rules: BarrierContract,
  precision: number
): Channel | null {
  const highOffset = clampInnerOffset(
    Math.min(inner.highOffset * 1.22, outer.highOffset * 0.92),
    outer.highOffset,
    rules.highBarrier
  );
  const lowOffset = clampInnerOffset(
    Math.min(inner.lowOffset * 1.22, outer.lowOffset * 0.92),
    outer.lowOffset,
    rules.lowBarrier
  );
  if (highOffset === null || lowOffset === null) return null;

  const high = formatBarrier(price + highOffset, precision);
  const low = formatBarrier(price - lowOffset, precision);
  if (low >= price || high <= price || low <= outer.low || high >= outer.high) return null;
  return {
    low,
    high,
    relativeLow: `-${lowOffset.toFixed(rules.lowBarrier.precision)}`,
    relativeHigh: `+${highOffset.toFixed(rules.highBarrier.precision)}`,
    lowOffset,
    highOffset,
  };
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The Stays Between request failed.';
}

function isNoReturnError(error: unknown): boolean {
  if (error instanceof Error) return error.message.toLowerCase().includes('no return');
  if (!isRecord(error)) return false;
  const detail = isRecord(error.error) ? error.error : error;
  return typeof detail.message === 'string' && detail.message.toLowerCase().includes('no return');
}

export function useStaysBetweenBot({
  ws,
  isConnected,
  isAuthenticated,
  activeSymbol,
}: StaysBetweenBotParams): StaysBetweenBot {
  const [channelWidthMode, setChannelWidthMode] = useState<ChannelWidthMode>('wide');
  const [hedgeEnabled, setHedgeEnabledState] = useState(true);
  const [stake, setStake] = useState('2.00');
  const [takeProfit, setTakeProfit] = useState('10');
  const [stopLoss, setStopLoss] = useState('10');
  const [isActive, setIsActive] = useState(false);
  const [isBuying, setIsBuying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('Train the signal, then start ATM.');
  const [signal, setSignal] = useState(INITIAL_SIGNAL);
  const [contractRules, setContractRules] = useState<ContractRules | null>(null);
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
    setContractRules(null);
    setPrice(null);
    setPrecision(Math.max(0, activeSymbol.pip_size >= 1 ? 0 : decimalPlaces(activeSymbol.pip_size)));
    setError(null);
    setStatus('Loading RANGE and UPORDOWN rules and training the signal…');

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
      fetchContractRules(ws, symbol),
    ]).then(([history, rules]) => {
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
      setContractRules(rules);
      setStatus(rules.upOrDown
        ? 'Signal trained. ATM is ready.'
        : 'Signal trained. Two-minute UPORDOWN is unavailable; turn Hedge OFF to run RANGE only.');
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

  const channels = contractRules && price !== null
    ? getChannel(
      price,
      signal.expectedRange2m,
      channelWidthMode,
      contractRules.range,
      contractRules.upOrDown,
      hedgeEnabled,
      precision
    )
    : null;
  const isReady = !!ws && isConnected && isAuthenticated && !!activeSymbol &&
    readyRef.current && signal.ready && !!contractRules && !!channels;

  const setHedgeEnabled = useCallback((enabled: boolean) => {
    setHedgeEnabledState((current) => {
      if (current === enabled) return current;
      setStake((currentStake) => {
        const previousDefault = current ? '2.00' : '1.00';
        const nextMinimum = enabled ? MIN_HEDGE_STAKE : MIN_STAKE;
        const parsed = Number(currentStake);
        if (currentStake === previousDefault || !Number.isFinite(parsed) || parsed < nextMinimum) {
          return enabled ? '2.00' : '1.00';
        }
        return currentStake;
      });
      return enabled;
    });
  }, []);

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
    if (!isActive || !isReady || !signal.eligible || !channels || price === null ||
        !ws || !activeSymbol || !contractRules || tradeInProgressRef.current) return;
    if (Date.now() - lastSettlementRef.current < 2500) return;

    const stakeValue = Number(stake);
    const minStake = hedgeEnabled ? MIN_HEDGE_STAKE : MIN_STAKE;
    const takeProfitValue = Number(takeProfit);
    const stopLossValue = Number(stopLoss);
    if (!Number.isFinite(stakeValue) || stakeValue < minStake) {
      setError(`Stake must be at least $${minStake.toFixed(2)}.`);
      return;
    }
    if (!Number.isFinite(takeProfitValue) || takeProfitValue <= 0 ||
        !Number.isFinite(stopLossValue) || stopLossValue <= 0) {
      setError('Take Profit and Stop Loss must be greater than zero.');
      return;
    }
    const legStake = hedgeEnabled ? roundStake(stakeValue / 2) : stakeValue;
    const legSpecs = hedgeEnabled
      ? [
        { kind: 'RANGE' as const, stake: legStake, channel: channels.outer, rules: contractRules.range },
        { kind: 'UPORDOWN' as const, stake: legStake, channel: channels.inner!, rules: contractRules.upOrDown! },
      ]
      : [
        { kind: 'RANGE' as const, stake: legStake, channel: channels.outer, rules: contractRules.range },
      ];
    tradeInProgressRef.current = true;
    setIsBuying(true);
    setError(null);
    setStatus(hedgeEnabled
      ? 'Calm compression confirmed. Requesting RANGE + UPORDOWN proposals…'
      : 'Calm compression confirmed. Requesting a RANGE proposal…');
    let watchdog: ReturnType<typeof setTimeout> | null = null;
    const subscriptions: Array<() => void> = [];
    const legs = new Map<TradeLeg['kind'], TradeLeg>();
    let settled = false;
    let acquisitionComplete = false;
    let upOrDownSkipped = false;

    const cleanup = () => {
      if (watchdog) clearTimeout(watchdog);
      subscriptions.splice(0).forEach((unsubscribe) => unsubscribe());
    };
    cleanupSettlementRef.current = cleanup;

    const updateOpenContract = () => {
      const nextLeg = [...legs.values()]
        .filter((leg) => !leg.settled)
        .sort((left, right) => left.expiresAt - right.expiresAt)[0];
      const nextOpenContract = nextLeg
        ? {
          contractId: nextLeg.contractId,
          expiresAt: nextLeg.expiresAt,
          remainingSeconds: Math.max(0, Math.ceil((nextLeg.expiresAt - Date.now()) / 1000)),
        }
        : null;
      setOpenContract(nextOpenContract);
      openContractRef.current = nextOpenContract;
    };

    const finishRound = () => {
      if (settled || !acquisitionComplete || legs.size === 0 ||
          [...legs.values()].some((leg) => !leg.settled)) return;
      settled = true;
      const realized = [...legs.values()].map((leg) => leg.profit);
      if (realized.some((profit) => profit === undefined)) {
        setError('A settled hedge leg did not include a realized profit value.');
        setStatus('Settlement data was incomplete; ATM stopped.');
        setIsActive(false);
        isActiveRef.current = false;
      } else {
        const roundNetProfit = roundStake(realized.reduce<number>(
          (total, profit) => total + (profit ?? 0),
          0
        ));
        const payout = [...legs.values()].reduce((total, leg) => total + (leg.payout ?? 0), 0);
        setStats((current) => ({
          totalTrades: current.totalTrades + 1,
          wins: current.wins + (roundNetProfit > 0 ? 1 : 0),
          losses: current.losses + (roundNetProfit <= 0 ? 1 : 0),
          netProfit: roundStake(current.netProfit + roundNetProfit),
        }));
        setStatus(
          `${roundNetProfit > 0 ? 'Won' : 'Lost'} ${hedgeEnabled ? 'hedge' : 'RANGE'} — payout ${payout.toFixed(2)} USD, ` +
          `net P&L ${roundNetProfit >= 0 ? '+' : ''}${roundNetProfit.toFixed(2)} USD.`
        );
      }
      lastSettlementRef.current = Date.now();
      setOpenContract(null);
      openContractRef.current = null;
      tradeInProgressRef.current = false;
      cleanup();
      cleanupSettlementRef.current = null;
    };

    const stopAfterFailure = (tradeError: unknown) => {
      if (settled || !mountedRef.current) return;
      setError(getErrorMessage(tradeError));
      setIsActive(false);
      isActiveRef.current = false;
      acquisitionComplete = true;
      if (legs.size > 0) {
        setStatus('A hedge leg could not be placed; managing purchased contract(s) to settlement.');
        finishRound();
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

    const formatOffset = (offset: number) => offset.toLocaleString(undefined, { maximumFractionDigits: 8 });
    const placeSell = (leg: TradeLeg) => {
      if (!leg.canSell || leg.settled || leg.sellRequested) return;
      leg.sellRequested = true;
      void ws.send({ sell: leg.contractId, price: 0 }).catch((sellError: unknown) => {
        if (settled) return;
        leg.sellRequested = false;
        setError(getErrorMessage(sellError));
        setStatus(`Early ${leg.kind} exit failed; continuing to manage the open contract.`);
        console.error(`[useStaysBetweenBot] early ${leg.kind} sell failed`, sellError);
      });
    };

    const refreshLiveStatus = (remainingSeconds: number) => {
      const liveNetParts: number[] = [];
      let liveNetAvailable = legs.size > 0;
      for (const leg of legs.values()) {
        if (leg.settled) {
          if (leg.profit === undefined) liveNetAvailable = false;
          else liveNetParts.push(leg.profit);
        } else if (leg.bidPrice !== undefined && leg.buyPrice !== undefined) {
          liveNetParts.push(leg.bidPrice - leg.buyPrice);
        } else {
          liveNetAvailable = false;
        }
      }
      const liveNet = liveNetAvailable
        ? roundStake(liveNetParts.reduce((total, amount) => total + amount, 0))
        : null;
      const netLabel = liveNet === null
        ? 'unavailable'
        : `${liveNet >= 0 ? '+' : '-'}$${Math.abs(liveNet).toFixed(2)}`;
      const range = channels.outer;
      const inner = channels.inner;
      const hasUpOrDownLeg = legs.has('UPORDOWN');
      const channelLabel = hedgeEnabled && hasUpOrDownLeg && inner
        ? `RANGE [-${formatOffset(range.lowOffset)}, +${formatOffset(range.highOffset)}] + ` +
          `UPORDOWN [-${formatOffset(inner.lowOffset)}, +${formatOffset(inner.highOffset)}]`
        : `RANGE [-${formatOffset(range.lowOffset)}, +${formatOffset(range.highOffset)}]`;
      setStatus(
        `${hasUpOrDownLeg ? 'Open Hedge' : 'Open RANGE'} (${remainingSeconds}s) • ${channelLabel} • Live Net: ${netLabel}` +
        `${upOrDownSkipped ? ' • UPORDOWN skipped (no return)' : ''}`
      );
    };

    const onSettlement = (
      kind: 'RANGE' | 'UPORDOWN',
      response: Record<string, unknown>
    ) => {
      const poc = (response as unknown as OpenContractResponse).proposal_open_contract;
      if (!poc) return;
      const leg = legs.get(kind);
      if (!leg || poc.contract_id !== leg.contractId) return;
      leg.buyPrice = finiteNumber(poc.buy_price) ?? leg.stake;
      leg.bidPrice = finiteNumber(poc.bid_price) ?? leg.bidPrice;
      leg.canSell = poc.is_valid_to_sell === 1 || poc.is_valid_to_sell === true;
      if (poc.date_expiry) leg.expiresAt = poc.date_expiry * 1000;

      const isSettled = poc.status === 'won' || poc.status === 'lost' ||
        !!poc.is_expired || !!poc.is_sold;
      if (isSettled && !leg.settled) {
        leg.settled = true;
        leg.profit = finiteNumber(poc.profit);
        leg.payout = finiteNumber(poc.payout);
      }
      updateOpenContract();

      if (!leg.settled && poc.status === 'open') {
        const liveProfit = leg.bidPrice === undefined || leg.buyPrice === undefined
          ? undefined
          : roundStake(leg.bidPrice - leg.buyPrice);
        const remainingSeconds = Math.max(0, Math.ceil((leg.expiresAt - Date.now()) / 1000));
        refreshLiveStatus(remainingSeconds);

        if (kind === 'RANGE') {
          const lockTarget = Math.max(0.05, roundStake(leg.stake * 0.08));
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
          if (liveProfit !== undefined && liveProfit >= lockTarget || barrierDanger) placeSell(leg);
        }

        const combinedNet = [...legs.values()].reduce((total, currentLeg) => {
          if (currentLeg.settled) return total + (currentLeg.profit ?? 0);
          if (currentLeg.bidPrice === undefined || currentLeg.buyPrice === undefined) return Number.NaN;
          return total + currentLeg.bidPrice - currentLeg.buyPrice;
        }, 0);
        const combinedLockTarget = roundStake(stakeValue * 0.10);
        if (Number.isFinite(combinedNet) && roundStake(combinedNet) >= combinedLockTarget) {
          for (const currentLeg of legs.values()) placeSell(currentLeg);
        }
      }
      finishRound();
    };

    void (async () => {
      try {
        for (const [index, legSpec] of legSpecs.entries()) {
          if (index > 0) await new Promise((resolve) => setTimeout(resolve, 100));
          if (index === 0 && (!mountedRef.current || !isActiveRef.current)) {
            acquisitionComplete = true;
            tradeInProgressRef.current = false;
            if (mountedRef.current) setIsBuying(false);
            cleanup();
            cleanupSettlementRef.current = null;
            return;
          }
          const requestProposal = (channel: Channel) => ws.send<ProposalResponse>({
            proposal: 1,
            amount: legSpec.stake,
            basis: 'stake',
            contract_type: legSpec.kind,
            currency: 'USD',
            duration: legSpec.rules.duration,
            duration_unit: legSpec.rules.durationUnit,
            barrier: channel.relativeHigh,
            barrier2: channel.relativeLow,
            underlying_symbol: activeSymbol.underlying_symbol,
          });
          let proposalResponse: ProposalResponse;
          if (legSpec.kind === 'UPORDOWN') {
            let initialResponse: ProposalResponse | undefined;
            let initialNoReturn = false;
            try {
              initialResponse = await requestProposal(legSpec.channel);
            } catch (proposalError) {
              if (!isNoReturnError(proposalError)) throw proposalError;
              initialNoReturn = true;
            }

            const initialPayout = finiteNumber(initialResponse?.proposal?.payout);
            const shouldRetry = initialNoReturn ||
              (initialPayout !== undefined && initialPayout <= legSpec.stake * 1.05);
            if (shouldRetry) {
              const widenedChannel = channels.inner && contractRules.upOrDown
                ? widenInnerChannel(price, channels.outer, legSpec.channel, contractRules.upOrDown, precision)
                : null;
              if (!widenedChannel) {
                upOrDownSkipped = true;
                setStatus('UPORDOWN offers no return within the safe barrier limits; managing RANGE.');
                continue;
              }

              try {
                proposalResponse = await requestProposal(widenedChannel);
              } catch (proposalError) {
                if (!isNoReturnError(proposalError)) throw proposalError;
                upOrDownSkipped = true;
                setStatus('UPORDOWN offers no return after widening; managing RANGE.');
                continue;
              }
              const widenedPayout = finiteNumber(proposalResponse.proposal?.payout);
              if (widenedPayout !== undefined && widenedPayout <= legSpec.stake * 1.05) {
                upOrDownSkipped = true;
                setStatus('UPORDOWN offers no return after widening; managing RANGE.');
                continue;
              }
            } else if (initialResponse) {
              proposalResponse = initialResponse;
            } else {
              throw new Error('Deriv returned an empty UPORDOWN proposal.');
            }
          } else {
            proposalResponse = await requestProposal(legSpec.channel);
          }
          if (!proposalResponse.proposal?.id) {
            throw new Error(`Deriv returned an empty ${legSpec.kind} proposal.`);
          }
          if (index === 0 && (!mountedRef.current || !isActiveRef.current)) {
            acquisitionComplete = true;
            tradeInProgressRef.current = false;
            if (mountedRef.current) setIsBuying(false);
            cleanup();
            cleanupSettlementRef.current = null;
            return;
          }
          const buyResponse = await ws.send<BuyResponse>({
            buy: proposalResponse.proposal.id,
            price: legSpec.stake,
          });
          const contractId = buyResponse.buy?.contract_id;
          if (!contractId) throw new Error(`Deriv returned an empty ${legSpec.kind} contract ID.`);
          const leg = {
            kind: legSpec.kind,
            stake: legSpec.stake,
            contractId,
            expiresAt: Date.now() + 120_000,
            settled: false,
            buyPrice: legSpec.stake,
            bidPrice: legSpec.stake,
            canSell: false,
            sellRequested: false,
          };
          legs.set(legSpec.kind, leg);
          updateOpenContract();
          if (!watchdog) {
            watchdog = setTimeout(() => {
              if (settled) return;
              settled = true;
              cleanup();
              cleanupSettlementRef.current = null;
              setError('A hedge contract did not settle within the 150-second safety window.');
              setStatus('Settlement watchdog reached. ATM stopped.');
              setIsActive(false);
              isActiveRef.current = false;
              setOpenContract(null);
              openContractRef.current = null;
              tradeInProgressRef.current = false;
            }, 150_000);
          }
          const subscription = await ws.subscribe({
            proposal_open_contract: 1,
            contract_id: contractId,
            subscribe: 1,
          }, (response) => onSettlement(legSpec.kind, response));
          if (settled || !mountedRef.current) {
            void subscription.unsubscribe();
            return;
          }
          subscriptions.push(subscription.unsubscribe);
          const nextStep = index < legSpecs.length - 1
            ? 'Placing the staggered hedge leg…'
            : 'Managing the 2-minute settlement…';
          setStatus(`${legSpec.kind} contract open. ${nextStep}`);
        }
        acquisitionComplete = true;
        finishRound();
      } catch (tradeError) {
        stopAfterFailure(tradeError);
      } finally {
        if (mountedRef.current) setIsBuying(false);
      }
    })();
  }, [
    isActive,
    isReady,
    signal,
    channels?.outer.high,
    channels?.outer.low,
    channels?.inner?.high,
    channels?.inner?.low,
    price,
    ws,
    activeSymbol,
    stake,
    hedgeEnabled,
    takeProfit,
    stopLoss,
    stats.netProfit,
    contractRules,
  ]);

  const resetStats = useCallback(() => {
    setStats({ totalTrades: 0, wins: 0, losses: 0, netProfit: 0 });
    setError(null);
  }, []);

  return {
    channelWidthMode,
    setChannelWidthMode,
    hedgeEnabled,
    setHedgeEnabled,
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
    lowBarrier: channels?.outer.low ?? null,
    highBarrier: channels?.outer.high ?? null,
    innerLowBarrier: channels?.inner?.low ?? null,
    innerHighBarrier: channels?.inner?.high ?? null,
    openContract,
    stats,
    resetStats,
    isReady,
  };
}
