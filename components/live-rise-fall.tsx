'use client';

/**
 * The real, functional Rise/Fall app (live WebSocket, real auth/trading),
 * rendered via RiseFallView. Optionally takes a no-code `appConfig` to render
 * the configurable control styles/order. Shared by the deployed page and the
 * editor (/edit) so the editor preview is fully live.
 */

import { useEffect, useRef } from 'react';
import { useSmartChartsApi } from '@/hooks/use-smartcharts-api';
import { useSmartChartChartData } from '@/hooks/use-smartchart-chart-data';
import { useRiseFallTrading } from '../hooks/use-rise-fall-trading';
import { useStaysBetweenBot } from '../hooks/use-stays-between-bot';
import { useDerivWSContext } from '@/components/custom/deriv-ws-provider';
import { useLogoSrc } from '@/components/custom/logo-src-provider';
import { RiseFallView } from './rise-fall-view';
import type { RiseFallAppConfig } from '../lib/app-config';

export function LiveRiseFall({
  appConfig,
  editMode,
  onSelect,
  selectedKey,
  rearrangeMode,
  onReorder,
  logoSrc: logoSrcOverride,
  appName,
  showAppName,
}: {
  appConfig?: RiseFallAppConfig;
  editMode?: boolean;
  onSelect?: (key: string) => void;
  selectedKey?: string | null;
  rearrangeMode?: boolean;
  onReorder?: (order: RiseFallAppConfig['order']) => void;
  /** Override the provider logo — used by the editor to show the previewed logo. */
  logoSrc?: string;
  appName?: string;
  showAppName?: boolean;
}) {
  const initialUrlSymbol = useRef<string | null | undefined>(undefined);
  if (initialUrlSymbol.current === undefined) {
    initialUrlSymbol.current = typeof window === 'undefined'
      ? null
      : new URLSearchParams(window.location.search).get('symbol');
  }

  const providerLogo = useLogoSrc();
  const logoSrc = logoSrcOverride ?? providerLogo;
  const { ws, isConnected, isExhausted, auth } = useDerivWSContext();
  const { authState, accounts, activeAccount, login, signUp, logout, switchAccount } = auth;

  const trading = useRiseFallTrading({
    ws,
    isConnected,
    isExhausted,
    isAuthenticated: !!auth.wsUrl,
    onAuthWSFailed: logout,
  });

  useEffect(() => {
    if (initialUrlSymbol.current !== null ||
        trading.activeSymbol?.underlying_symbol !== '1HZ100V' ||
        !trading.symbols.some((symbol) => symbol.underlying_symbol === 'R_100')) return;
    trading.selectSymbol('R_100');
  }, [trading.activeSymbol, trading.selectSymbol, trading.symbols]);

  const bot = useStaysBetweenBot({
    ws: trading.ws,
    isConnected: trading.isConnected,
    isAuthenticated: authState === 'authenticated',
    activeSymbol: trading.activeSymbol,
  });

  const { chartData } = useSmartChartChartData(trading.ws, trading.isConnected, trading.symbols);
  const { getQuotes, subscribeQuotes, unsubscribeQuotes } = useSmartChartsApi(trading.ws);

  return (
    <RiseFallView
      authState={authState}
      accounts={accounts}
      activeAccount={activeAccount}
      onLogin={login}
      onSignUp={signUp}
      onLogout={logout}
      onSwitchAccount={switchAccount}
      logoSrc={logoSrc}
      appName={appName}
      showAppName={showAppName}
      isConnected={trading.isConnected}
      isLoading={trading.isLoading}
      error={trading.error}
      symbols={trading.symbols}
      activeSymbol={trading.activeSymbol}
      selectSymbol={trading.selectSymbol}
      prices={trading.prices}
      pipSize={trading.pipSize}
      bot={bot}
      openPositions={trading.openPositions}
      chartData={chartData}
      getQuotes={getQuotes}
      subscribeQuotes={subscribeQuotes}
      unsubscribeQuotes={unsubscribeQuotes}
      appConfig={appConfig}
      editMode={editMode}
      rearrangeMode={rearrangeMode}
    />
  );
}
