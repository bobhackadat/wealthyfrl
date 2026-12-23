export interface StaysBetweenSignal {
  atr10: number;
  baselineAtr100: number;
  compressionPct: number;
  recentMaxShock: number;
  expectedRange2m: number;
  eligible: boolean;
  ready: boolean;
}

const BASELINE_TICKS = 100;
const ATR_TICKS = 10;
const SHOCK_TICKS = 8;

export class StaysBetweenSignalTracker {
  private previousPrice: number | null = null;
  private steps: number[] = [];
  private stepTotal = 0;

  update(price: number, symbol: string): StaysBetweenSignal {
    if (Number.isFinite(price)) {
      if (this.previousPrice !== null) {
        const step = Math.abs(price - this.previousPrice);
        this.steps.push(step);
        this.stepTotal += step;
        if (this.steps.length > BASELINE_TICKS) {
          this.stepTotal -= this.steps.shift()!;
        }
      }
      this.previousPrice = price;
    }

    const baselineAtr100 = this.steps.length
      ? this.stepTotal / this.steps.length
      : 0;
    const atr10 = this.steps.length
      ? this.steps.slice(-ATR_TICKS).reduce((sum, step) => sum + step, 0) /
        Math.min(this.steps.length, ATR_TICKS)
      : 0;
    const recentMaxShock = baselineAtr100 > 0
      ? Math.max(...this.steps.slice(-SHOCK_TICKS)) / baselineAtr100
      : 0;
    const ready = this.steps.length >= BASELINE_TICKS && baselineAtr100 > 0;
    const compressionPct = ready
      ? Math.round((atr10 / baselineAtr100) * 100)
      : 0;
    const tickIntervalSeconds = symbol.startsWith('1HZ') ? 1 : 2;
    const expectedRange2m = baselineAtr100 > 0
      ? baselineAtr100 * Math.sqrt(120 / tickIntervalSeconds)
      : 0;

    return {
      atr10,
      baselineAtr100,
      compressionPct,
      recentMaxShock,
      expectedRange2m,
      eligible: ready && compressionPct <= 75 && recentMaxShock <= 2.2,
      ready,
    };
  }
}
