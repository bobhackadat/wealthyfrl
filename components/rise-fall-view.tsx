'use client';

import dynamic from 'next/dynamic';
import { Localize } from '@deriv-com/translations';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Footer, FooterBar } from '@/components/custom/footer';
import { Header } from '@/components/custom/header';
import { useAppTranslations } from '@/components/custom/i18n-provider';
import { SymbolSelector } from '@/components/custom/symbol-selector';
import { ThemeToggle } from '@/components/custom/theme-toggle';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useIsMobile } from '@/hooks/use-is-mobile';
import { useContractMarkers } from '@/hooks/use-contract-markers';
import { useMemo, type CSSProperties } from 'react';
import { Ban } from 'lucide-react';
import type { useStaysBetweenBot } from '../hooks/use-stays-between-bot';
import type { RiseFallAppConfig } from '../lib/app-config';

/**
 * A zone overlaid on the chart region. Two modes:
 *  - not-editable (no onClick): ⛔ "… · not editable" hint on hover.
 *  - selectable (onClick): clickable to select; ring highlights when selected.
 * Either way it blocks direct chart interaction in edit mode.
 */
function FixedZone({
  label,
  style,
  onClick,
  selected,
}: {
  label: string;
  style: CSSProperties;
  onClick?: () => void;
  selected?: boolean;
}) {
  const { localize } = useAppTranslations();
  const selectable = !!onClick;
  return (
    <div
      className={`group/zone absolute left-0 right-0 z-[60] ${selectable ? 'cursor-pointer' : ''}`}
      style={style}
      onClick={onClick}
    >
      <div
        className={[
          'pointer-events-none absolute inset-0 rounded-md ring-2 ring-inset transition-opacity',
          selected
            ? 'opacity-100 ring-primary'
            : 'opacity-0 ring-muted-foreground/30 group-hover/zone:opacity-100',
        ].join(' ')}
      >
        <span className="absolute left-3 top-2 flex items-center gap-1.5 rounded-md bg-background/90 px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-sm ring-1 ring-border">
          {!selectable && <Ban className="h-3.5 w-3.5" />}
          {selectable ? label : localize('{{label}} · not editable', { label })}
        </span>
      </div>
    </div>
  );
}
import type {
  AuthState,
  DerivAccount,
  ActiveSymbol,
} from '@deriv/core';
import type { UseSmartChartsApiReturn } from '@/hooks/use-smartcharts-api';
import type { SmartChartChartData } from '@/hooks/use-smartchart-chart-data';
import type { OpenPosition } from '../lib/types';

const RiseFallChart = dynamic(() => import('./rise-fall-chart').then(module => module.RiseFallChart), {
  ssr: false,
  loading: () => (
    <div className="h-full w-full animate-pulse rounded-md border border-border/50 dark:border-white/[0.08] bg-muted/30" />
  ),
});

type BotState = ReturnType<typeof useStaysBetweenBot>;

function StaysBetweenPanel({ bot }: { bot: BotState }) {
  const { localize } = useAppTranslations();
  const formatBarrier = (value: number | null) =>
    value === null ? '—' : value.toLocaleString(undefined, { maximumFractionDigits: 8 });
  const countdown = bot.openContract
    ? `${Math.floor(bot.openContract.remainingSeconds / 60)}:${String(bot.openContract.remainingSeconds % 60).padStart(2, '0')}`
    : null;
  const statusLine = countdown
    ? `${bot.hedgeEnabled ? 'Hedge' : 'RANGE'} open • settles in ${countdown}`
    : `Compression ${bot.signal.compressionPct}% • Channel [${formatBarrier(bot.lowBarrier)}, ${formatBarrier(bot.highBarrier)}]`;

  return (
    <section className="rounded-2xl border border-fuchsia-500/30 bg-slate-950 p-4 text-white shadow-xl shadow-fuchsia-950/20">
      <header className="flex items-center justify-between gap-3">
        <div>
          <div className="text-[11px] font-semibold tracking-[0.2em] text-fuchsia-300">AUTOMATED TRADING</div>
          <h2 className="mt-1 text-lg font-bold tracking-wide">STAYS BETWEEN</h2>
        </div>
        <span className="rounded-full border border-fuchsia-400/40 bg-fuchsia-500/10 px-3 py-1 text-xs font-bold tracking-wider text-fuchsia-200">
          RANGE
        </span>
      </header>

      <div className="mt-4 grid grid-cols-3 gap-1 rounded-full border border-white/10 bg-white/5 p-1">
        {([
          ['wide', 'Wide ~1.65x'],
          ['medium', 'Medium ~2.0x'],
        ] as const).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            aria-pressed={bot.channelWidthMode === mode}
            onClick={() => bot.setChannelWidthMode(mode)}
            className={`rounded-full px-2 py-2 text-xs font-semibold transition-colors ${
              bot.channelWidthMode === mode
                ? 'bg-fuchsia-500 text-white shadow-md shadow-fuchsia-950/40'
                : 'text-slate-300 hover:bg-white/10'
            }`}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={bot.hedgeEnabled}
          onClick={() => bot.setHedgeEnabled(!bot.hedgeEnabled)}
          disabled={bot.isActive || bot.isBuying || !!bot.openContract}
          className={`rounded-full px-2 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            bot.hedgeEnabled
              ? 'bg-fuchsia-500 text-white shadow-md shadow-fuchsia-950/40'
              : 'text-slate-300 hover:bg-white/10'
          }`}
        >
          Hedge: {bot.hedgeEnabled ? 'ON' : 'OFF'}
        </button>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2">
        {([
          ['Stake', bot.stake, bot.setStake, bot.hedgeEnabled ? '0.70' : '0.35', '0.01'],
          ['Take Profit', bot.takeProfit, bot.setTakeProfit, '10', '0.01'],
          ['Stop Loss', bot.stopLoss, bot.setStopLoss, '10', '0.01'],
        ] as const).map(([label, value, setter, min, step]) => (
          <label key={label} className="min-w-0 text-[11px] font-medium text-slate-300">
            {label}
            <Input
              type="number"
              min={min}
              step={step}
              value={value}
              onChange={(event) => setter(event.target.value)}
              disabled={bot.isActive || bot.isBuying}
              className="mt-1 h-9 border-white/10 bg-slate-900 px-2 text-sm text-white focus-visible:ring-fuchsia-500"
            />
          </label>
        ))}
      </div>

      <div className="mt-3 rounded-xl border border-fuchsia-400/20 bg-fuchsia-500/10 px-3 py-2 text-center text-xs font-medium text-fuchsia-100">
        {bot.hedgeEnabled
          ? `RANGE [${formatBarrier(bot.lowBarrier)}, ${formatBarrier(bot.highBarrier)}] + UPORDOWN [${formatBarrier(bot.innerLowBarrier)}, ${formatBarrier(bot.innerHighBarrier)}]`
          : `RANGE [${formatBarrier(bot.lowBarrier)}, ${formatBarrier(bot.highBarrier)}]`}
        {' • 2m • Compression '}{bot.signal.compressionPct}%
      </div>

      <p className="mt-3 min-h-5 text-center text-xs text-slate-300" aria-live="polite">
        <span className={bot.signal.eligible ? 'text-emerald-300' : 'text-slate-400'}>
          {bot.signal.eligible && !countdown ? 'Calm compression armed • ' : ''}
        </span>
        {statusLine}
      </p>
      <p className="text-center text-[11px] text-slate-400">{bot.status}</p>
      {bot.error && <p className="mt-2 text-center text-xs text-rose-300">{bot.error}</p>}

      <Button
        type="button"
        onClick={bot.toggleActive}
        disabled={!bot.isActive && (!bot.isReady || bot.isBuying)}
        className="mt-3 h-11 w-full rounded-xl bg-violet-600 font-bold tracking-wide text-white shadow-lg shadow-violet-950/40 hover:bg-violet-500 disabled:bg-violet-900/50"
      >
        {bot.isActive ? 'Stop ATM' : bot.isBuying ? 'Placing trade…' : 'ATM'}
      </Button>

      <div className="mt-4">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-bold tracking-[0.16em] text-slate-300">SESSION PERFORMANCE</h3>
          <button
            type="button"
            onClick={bot.resetStats}
            className="text-xs font-medium text-fuchsia-300 hover:text-fuchsia-200"
          >
            {localize('Reset')}
          </button>
        </div>
        <div className="mt-2 grid grid-cols-4 gap-2">
          {([
            ['Total Trades', String(bot.stats.totalTrades)],
            ['Wins', String(bot.stats.wins)],
            ['Losses', String(bot.stats.losses)],
            ['Net P&L', `${bot.stats.netProfit >= 0 ? '+' : ''}${bot.stats.netProfit.toFixed(2)}`],
          ] as const).map(([label, value]) => (
            <div key={label} className="min-w-0 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-2 text-center">
              <div className="truncate text-[9px] leading-3 text-slate-400">{label}</div>
              <div className={`mt-1 truncate text-sm font-bold ${label === 'Net P&L' && bot.stats.netProfit < 0 ? 'text-rose-300' : 'text-white'}`}>
                {value}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export interface RiseFallViewProps {
  // Auth
  authState: AuthState;
  accounts: DerivAccount[];
  activeAccount: DerivAccount | null;
  onLogin: () => Promise<void>;
  onSignUp: () => Promise<void>;
  onLogout: () => void;
  onSwitchAccount: (accountId: string) => Promise<void>;

  // Connection / loading
  isConnected: boolean;
  isLoading: boolean;
  error: string | null;

  // Market data
  symbols: ActiveSymbol[];
  activeSymbol: ActiveSymbol | null;
  selectSymbol: (symbol: string) => void;
  /** Recent price window + pip size for the active symbol — powers the
   *  Symbol Selector's movement indicator when the chart is hidden. */
  prices?: number[];
  pipSize?: number;

  bot: BotState;

  // Positions
  openPositions: OpenPosition[];

  // Chart data (elevated to page so preview can inject frozen mocks)
  chartData: SmartChartChartData | undefined;
  getQuotes: UseSmartChartsApiReturn['getQuotes'];
  subscribeQuotes: UseSmartChartsApiReturn['subscribeQuotes'];
  unsubscribeQuotes: UseSmartChartsApiReturn['unsubscribeQuotes'];
  /** Passed to SmartChart. Set to false for a frozen preview. Defaults to true. */
  isLive?: boolean;
  /**
   * Unix epoch (seconds) to freeze the chart at. When set, SmartCharts renders
   * a static historical snapshot and never sets up a live subscription.
   */
  endEpoch?: number;

  // Branding (used by preview route; no-op in the real app)
  logoSrc?: string;
  appName?: string;
  showAppName?: boolean;

  /** No-code config continues to control chart visibility and layout. */
  appConfig?: RiseFallAppConfig;
  /** Edit mode — components become selectable (click opens their accordion). */
  editMode?: boolean;
  /** Rearrange mode — drag blocks in the phone to reorder the layout. */
  rearrangeMode?: boolean;
}

export function RiseFallView({
  authState,
  accounts,
  activeAccount,
  onLogin,
  onSignUp,
  onLogout,
  onSwitchAccount,
  isConnected,
  isLoading,
  error,
  symbols,
  activeSymbol,
  selectSymbol,
  prices,
  pipSize,
  bot,
  openPositions,
  chartData,
  getQuotes,
  subscribeQuotes,
  unsubscribeQuotes,
  isLive,
  endEpoch,
  logoSrc,
  appName,
  showAppName,
  appConfig,
  editMode,
  rearrangeMode,
}: RiseFallViewProps) {
  const { localize, locale } = useAppTranslations();
  const isMobile = useIsMobile();
  const chartHidden = appConfig?.chart?.hidden ?? false;
  const inFlowFooter = !!appConfig && isMobile;
  const contractMarkers = useContractMarkers(
    openPositions,
    activeSymbol?.underlying_symbol,
    isMobile,
    locale
  );

  // In edit mode, login/sign-up/account actions are inert (no OAuth navigation
  // out of the editor) — only the theme toggle stays interactive.
  const headerEl = useMemo(() => {
    const noop = () => {};
    const noopAsync = async () => {};
    return (
      <Header
        authState={authState}
        accounts={accounts}
        activeAccount={activeAccount}
        onLogin={editMode ? noopAsync : onLogin}
        onSignUp={editMode ? noopAsync : onSignUp}
        onLogout={editMode ? noop : onLogout}
        onSwitchAccount={editMode ? noopAsync : onSwitchAccount}
        logoSrc={logoSrc}
        appName={appName}
        showAppName={showAppName}
        actions={<ThemeToggle />}
      />
    );
  }, [
    authState,
    accounts,
    activeAccount,
    editMode,
    onLogin,
    onSignUp,
    onLogout,
    onSwitchAccount,
    logoSrc,
    appName,
    showAppName,
  ]);

  // The chart + symbol block. Used in the standard 2-column layout (left column)
  // and as a reorderable block in the no-code layout. When the chart is hidden,
  // the SmartChart is NOT mounted at all (so nothing bleeds through) and a
  // standalone Symbol Selector takes its place so users can still switch markets.
  const chartBlock = useMemo(
    () =>
      chartHidden ? (
        <div className="rf-chart-hidden relative">
          <div className={editMode ? 'pointer-events-none select-none' : ''}>
            <SymbolSelector
              symbols={symbols}
              activeSymbol={activeSymbol}
              onSymbolChange={selectSymbol}
              prices={prices}
              pipSize={pipSize}
            />
          </div>
          {editMode && !rearrangeMode && (
            <FixedZone label={localize('Symbol picker')} style={{ top: 0, bottom: 0 }} />
          )}
        </div>
      ) : (
        <div className="relative max-lg:h-[45dvh] lg:h-[min(33.6rem,66vh)] lg:min-h-[384px]">
          <div className={`h-full ${editMode ? 'pointer-events-none select-none' : ''}`}>
            {chartData ? (
              <RiseFallChart
                symbolKey="rise-fall-chart"
                symbol={activeSymbol?.underlying_symbol}
                isConnectionOpened={isConnected}
                isMobile={isMobile}
                chartData={chartData}
                getQuotes={getQuotes}
                subscribeQuotes={subscribeQuotes}
                unsubscribeQuotes={unsubscribeQuotes}
                onSymbolChange={selectSymbol}
                isLive={isLive}
                endEpoch={endEpoch}
                contractsArray={contractMarkers}
              />
            ) : (
              <Skeleton className="h-full w-full rounded-md" />
            )}
          </div>

          {editMode && !rearrangeMode && (
            <>
              <FixedZone label={localize('Symbol picker')} style={{ top: 0, height: 54 }} />
              <FixedZone label={localize('Chart')} style={{ top: 54, bottom: 0 }} />
            </>
          )}
        </div>
      ),
    [
      chartHidden,
      symbols,
      prices,
      pipSize,
      editMode,
      chartData,
      activeSymbol,
      isConnected,
      isMobile,
      getQuotes,
      subscribeQuotes,
      unsubscribeQuotes,
      selectSymbol,
      isLive,
      endEpoch,
      contractMarkers,
      rearrangeMode,
      localize,
    ]
  );

  if (error) {
    return (
      <main className="flex flex-col bg-background items-center justify-center px-4 min-h-dvh">
        <Card className="max-w-md w-full">
          <CardHeader>
            <CardTitle className="text-destructive">
              <Localize i18n_default_text="Connection Error" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">{error}</p>
          </CardContent>
        </Card>
      </main>
    );
  }

  const renderConfigurable = (withChart: boolean) => (
    <>
      {withChart && chartBlock}
      <StaysBetweenPanel bot={bot} />
    </>
  );

  return (
    <main
      className={`flex flex-col max-lg:h-dvh lg:overflow-visible ${
        editMode ? 'bg-muted/50' : 'bg-background'
      }`}
    >
      {editMode ? (
        <div className="group/hdr sticky top-0 z-50">
          {headerEl}
          {/* Hover hint: a ring + a LEFT-aligned chip so it never covers the
              right-side theme toggle (which stays usable). pointer-events-none
              so nothing here blocks clicks. */}
          <div className="pointer-events-none absolute inset-0 z-[60] opacity-0 ring-2 ring-inset ring-muted-foreground/25 transition-opacity group-hover/hdr:opacity-100">
            <span className="absolute left-3 top-1/2 flex -translate-y-1/2 items-center gap-1.5 rounded-md bg-background/90 px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-sm ring-1 ring-border">
              <Ban className="h-3.5 w-3.5" />
              <Localize i18n_default_text="Not editable" />
            </span>
          </div>
        </div>
      ) : (
        headerEl
      )}

      {appConfig ? (
        isMobile ? (
          /* No-code mobile layout: a single, reorderable column of blocks. The
             chart + symbol dropdown is one block (chartSlot); controls follow
             the configured order. */
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
            <div className="mx-auto flex w-full max-w-md flex-col gap-3 px-3 py-3">
              {isLoading ? <Skeleton className="h-48 w-full rounded-xl" /> : renderConfigurable(true)}
            </div>
          </div>
        ) : chartHidden ? (
          /* No-code desktop, chart OFF: a single centered column (symbol picker
             + controls stacked) at the controls' width — no wide empty chart
             column, and the height grows to fit its content (no inner scroll). */
          <div className="mx-auto flex w-full max-w-md flex-col gap-3 px-4 py-4">
            {isLoading ? (
              <Skeleton className="h-96 w-full rounded-xl" />
            ) : (
              renderConfigurable(true)
            )}
          </div>
        ) : (
          /* No-code desktop, chart ON: 2-column (chart left, controls card
             right). The card grows to its content height (no fixed height /
             inner scrollbar) — desktop has the vertical space. */
          <div className="flex w-full max-w-7xl mx-auto flex-col px-4 py-4 gap-3">
            <div className="grid grid-cols-[1fr_400px] gap-4 items-start">
              <div>{chartBlock}</div>
              {isLoading ? (
                <Skeleton className="h-[min(33.6rem,66vh)] min-h-[384px] w-full rounded-xl" />
              ) : (
                <Card>
                  <CardContent className="pt-4">{renderConfigurable(false)}</CardContent>
                </Card>
              )}
            </div>
          </div>
        )
      ) : (
        /* Standard layout (unchanged): 2-column chart + controls card. */
        <div className="flex w-full max-w-7xl mx-auto flex-col max-lg:px-0 max-lg:py-0 px-3 py-2 sm:px-4 sm:py-4 gap-2 sm:gap-3 max-lg:flex-1 max-lg:min-h-0 max-lg:overflow-hidden lg:flex-none lg:overflow-visible">
          <div className="max-lg:flex max-lg:flex-col max-lg:flex-1 max-lg:min-h-0 lg:grid lg:grid-cols-[1fr_400px] lg:gap-4">
            <div className="max-lg:shrink-0 flex flex-col gap-2 max-lg:px-3 max-lg:pb-2 pt-2 lg:py-0">
              {chartBlock}
            </div>
            <div className="max-lg:flex-1 max-lg:min-h-0 max-lg:overflow-y-auto max-lg:overscroll-contain max-lg:px-3 max-lg:border-t max-lg:border-border max-lg:pt-3 max-lg:pb-28 lg:pt-0 flex flex-col gap-3">
              {isLoading ? (
                <Skeleton className="lg:h-[min(33.6rem,66vh)] lg:min-h-[384px] max-lg:h-48 w-full rounded-xl" />
              ) : (
                <Card className="lg:h-[min(33.6rem,66vh)] lg:min-h-[384px] lg:overflow-y-auto">
                  <CardContent className="pt-4">
                    <StaysBetweenPanel bot={bot} />
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        </div>
      )}

      {inFlowFooter ? (
        /* Unpinned mobile: the same band the pinned bar ends in, minus the Buy
           button — in flow at the end of the h-dvh column, so the scroll area
           ends where it begins and nothing reserves clearance for it. Sharing
           the band is what keeps the footer from moving when the pin toggles. */
        <FooterBar />
      ) : (
        /* Fixed footer — desktop and the standard layout, which scroll the
           document rather than an inner column. */
        <div className="fixed bottom-0 left-0 right-0 py-2 text-center bg-background/80 backdrop-blur-sm">
          <Footer />
        </div>
      )}

    </main>
  );
}
