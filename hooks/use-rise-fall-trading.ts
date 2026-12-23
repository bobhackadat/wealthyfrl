'use client';

import type { DerivWS, ActiveSymbol, Tick } from '@deriv/core';
import { useBaseTrading } from '@/hooks/use-base-trading';
import type { UseBaseTradingParams } from '@/hooks/use-base-trading';
import type { ClosedPosition, OpenPosition } from '../lib/types';

const CONTRACT_TYPES = ['CALL', 'PUT'];

interface UseRiseFallTradingReturn {
  ws: DerivWS | null;
  isConnected: boolean;
  isLoading: boolean;
  error: string | null;
  symbols: ActiveSymbol[];
  activeSymbol: ActiveSymbol | null;
  selectSymbol: (symbol: string) => void;
  currentTick: Tick | null;
  prices: number[];
  pipSize: number;
  openPositions: OpenPosition[];
  closedPositions: ClosedPosition[];
  sellContract: (contractId: number, bidPrice: string) => Promise<void>;
  sellingId: number | null;
  sellError: string | null;
  clearSellError: () => void;
}

export type UseRiseFallTradingParams = Pick<
  UseBaseTradingParams,
  'ws' | 'isConnected' | 'isExhausted' | 'isAuthenticated' | 'onAuthWSFailed'
>;

export function useRiseFallTrading({
  ws,
  isConnected,
  isExhausted,
  isAuthenticated,
  onAuthWSFailed,
}: UseRiseFallTradingParams): UseRiseFallTradingReturn {
  const trading = useBaseTrading({
    ws,
    isConnected,
    isExhausted,
    isAuthenticated,
    onAuthWSFailed,
    contractTypes: CONTRACT_TYPES,
  });

  return {
    ws: trading.ws,
    isConnected: trading.isConnected,
    isLoading: trading.isLoading,
    error: trading.error,
    symbols: trading.symbols,
    activeSymbol: trading.activeSymbol,
    selectSymbol: trading.selectSymbol,
    currentTick: trading.currentTick,
    prices: trading.prices,
    pipSize: trading.pipSize,
    openPositions: trading.openPositions,
    closedPositions: trading.closedPositions,
    sellContract: trading.sellContract,
    sellingId: trading.sellingId,
    sellError: trading.sellError,
    clearSellError: trading.clearSellError,
  };
}
