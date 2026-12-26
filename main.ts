// Dip-Ladder Contrarian — hourly Solana bars (agent-fun/bars-replay/v1).
//
// Idea: on hourly crypto bars the 12-48h move mean-reverts more often than it
// trends, so this bot buys weakness on a ladder and banks strength, instead of
// chasing momentum. It keeps a diversified base across all seven symbols so a
// straight-up window still pays, raises total exposure as the market's median
// 24h return falls (probe -> press into the dip, capped per symbol), tilts
// weights toward the assets that fell most over 24-48h, harvests part of a
// position after a solid bounce, and trails the rest. Rebalancing is slow
// (daily, wide band) because fees plus pool impact punish churn at this size.
//
// Deterministic: no clock, no environment, no randomness. Orders decided on a
// bar fill at the next bar's open (latency 1); sells never fund same-bar buys,
// so buys are sized from cash on hand only.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const MAX_SLIPPAGE_BPS = 800;
const DEEP_WEIGHT: Record<string, number> = {
  SOL: 1.3, JITOSOL: 1.2, WETH: 1.2, RAY: 0.9, WIF: 0.85, FARTCOIN: 0.8, POPCAT: 0.75,
};

// Revised parameters. v1 (rebal 6h, band 4%, trail 4.5%) churned 58 trades on
// the dev window for -$303: fees and pool impact ate the reversal edge.
// A grid over dev sub-windows, mirrored regimes and block-bootstrap windows
// favoured slow rebalancing, a wider band, a deeper dip ladder, a longer
// 48h dip lookback, a softer weight tilt and a wider trail (see README).
const P = {
  baseExpo: 0.48,
  dipExpo: 0.45,
  dipScale: 0.04,
  expoMin: 0.38,
  expoMax: 0.95,
  a24: 1.0,
  a48: 1.0,
  wScale: 0.08,
  cap: 0.24,
  band: 0.06,
  rebalBars: 24,
  harvestAt: 0.05,
  harvestFrac: 0.4,
  trail: 0.09,
  trailMinGain: 0.01,
  blend: 0.2,
};

const hist = new Map<string, number[]>();
const peak = new Map<string, number>();
const harvested = new Set<string>();
const heldBefore = new Set<string>();
let started = false;
let lastRebal = -1000;

function ret(sym: string, k: number): number {
  const h = hist.get(sym) ?? [];
  const back = Math.min(k, h.length - 1);
  if (back <= 0) return 0;
  return Math.log(h[h.length - 1] / h[h.length - 1 - back]);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

await runBars({
  onBatch(state, batch) {
    const symbols = state.hello.symbols.map((s) => s.symbol);
    for (const b of batch.bars) {
      const h = hist.get(b.symbol) ?? [];
      h.push(Number(BigInt(b.c)));
      hist.set(b.symbol, h);
    }
    if (state.warmingUp) return [];
    const i = state.seq - state.warmupBars;
    const equityUsd = Number(state.equity) / 1e6;
    const cashUsd = Number(state.cash) / 1e6;
    const orders: OrderInput[] = [];

    // Track peaks / fresh positions from the account snapshot.
    for (const sym of symbols) {
      const pos = state.positions.get(sym);
      const close = state.close(sym);
      if (pos && pos.qty > 0n && close !== null) {
        const px = Number(close);
        if (!heldBefore.has(sym)) {
          peak.set(sym, px);
          harvested.delete(sym);
        } else {
          peak.set(sym, Math.max(peak.get(sym) ?? px, px));
        }
        heldBefore.add(sym);
      } else {
        heldBefore.delete(sym);
        peak.delete(sym);
        harvested.delete(sym);
      }
    }

    // First tradeable batch: diversified base, deep pools weighted up.
    if (!started) {
      started = true;
      lastRebal = i;
      const priced = symbols.filter((s) => state.close(s) !== null);
      const tot = priced.reduce((a, s) => a + (DEEP_WEIGHT[s] ?? 0.8), 0);
      for (const sym of priced) {
        const usd = equityUsd * P.baseExpo * ((DEEP_WEIGHT[sym] ?? 0.8) / tot);
        const notional = BigInt(Math.round(usd * 1e6));
        if (notional >= BigInt(state.hello.fees.min_notional_quote_units)) {
          orders.push({ side: 'buy', symbol: sym, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
      return orders;
    }

    // Exits first, checked every bar: harvest a bounce, trail a winner.
    for (const sym of symbols) {
      const pos = state.positions.get(sym);
      const close = state.close(sym);
      if (!pos || pos.qty === 0n || close === null) continue;
      const meta = state.symbols.get(sym);
      if (!meta) continue;
      // Average entry price (raw scale) from cost incl. fees.
      const scale = 10n ** BigInt(meta.qty_scale + meta.price_scale - state.hello.capital.quote_scale);
      const entryPx = Number((pos.cost * scale) / pos.qty);
      const px = Number(close);
      const gain = entryPx > 0 ? px / entryPx - 1 : 0;
      const drop = px / (peak.get(sym) ?? px) - 1;
      if (gain >= P.harvestAt && !harvested.has(sym)) {
        const qty = (pos.qty * BigInt(Math.round(P.harvestFrac * 10000))) / 10000n;
        if (qty > 0n) orders.push({ side: 'sell', symbol: sym, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        harvested.add(sym);
      } else if (drop <= -P.trail && gain > P.trailMinGain) {
        orders.push({ side: 'sell', symbol: sym, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
    if (orders.length > 0) return orders;

    if (i - lastRebal < P.rebalBars) return [];
    lastRebal = i;

    const med24 = median(symbols.map((s) => ret(s, 24)));
    const breadth = symbols.filter((s) => ret(s, 24) > 0).length / symbols.length;
    // Exposure ladder: press into a market dip, ease off after a run-up.
    const expo = clamp(
      P.baseExpo + P.dipExpo * clamp(-med24 / P.dipScale, -1, 1),
      P.expoMin,
      P.expoMax,
    );
    // Contrarian tilt, with a small momentum blend only in a broad up-move.
    const blend = breadth >= 0.57 ? P.blend * clamp(med24 / 0.05, 0, 1) : 0;
    const raw = new Map<string, number>();
    for (const sym of symbols) {
      const dip = -(P.a24 * ret(sym, 24) + P.a48 * ret(sym, 48));
      const mom = P.a24 * ret(sym, 24) + P.a48 * ret(sym, 48);
      const score = (1 - blend) * dip + blend * mom;
      raw.set(sym, Math.exp(clamp(score / P.wScale, -2.5, 2.5)));
    }
    const totRaw = [...raw.values()].reduce((a, b) => a + b, 0);
    const target = new Map<string, number>();
    for (const sym of symbols) target.set(sym, Math.min(P.cap, (expo * (raw.get(sym) ?? 0)) / totRaw));
    for (let iter = 0; iter < 3; iter++) {
      const used = [...target.values()].reduce((a, b) => a + b, 0);
      const rem = expo - used;
      if (rem < 0.01) break;
      const uncapped = symbols.filter((s) => (target.get(s) ?? 0) < P.cap - 1e-9);
      if (uncapped.length === 0) break;
      const uncRaw = uncapped.reduce((a, s) => a + (raw.get(s) ?? 0), 0);
      for (const sym of uncapped) {
        target.set(sym, Math.min(P.cap, (target.get(sym) ?? 0) + (rem * (raw.get(sym) ?? 0)) / uncRaw));
      }
    }

    const curWeight = (sym: string): number => {
      const pos = state.positions.get(sym);
      if (!pos || pos.qty === 0n || equityUsd <= 0) return 0;
      return Number(state.value(sym, pos.qty)) / 1e6 / equityUsd;
    };

    for (const sym of symbols) {
      const pos = state.positions.get(sym);
      if (!pos || pos.qty === 0n) continue;
      const over = curWeight(sym) - (target.get(sym) ?? 0);
      if (over > P.band) {
        const frac = Math.min(1, (over * equityUsd) / (curWeight(sym) * equityUsd));
        const qty = (pos.qty * BigInt(Math.round(frac * 10000))) / 10000n;
        if (qty > 0n) orders.push({ side: 'sell', symbol: sym, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }

    const buys: Array<[string, number]> = [];
    for (const sym of symbols) {
      const under = (target.get(sym) ?? 0) - curWeight(sym);
      if (under > P.band) buys.push([sym, under * equityUsd]);
    }
    const need = buys.reduce((a, [, u]) => a + u, 0);
    if (need > 0) {
      const scale = Math.min(1, (cashUsd * 0.995) / need);
      for (const [sym, usd] of buys) {
        const amt = usd * scale;
        if (amt < 50) continue;
        let notional = BigInt(Math.round(amt * 1e6));
        const room = state.weightRoom(sym);
        if (notional > room) notional = room;
        if (notional >= BigInt(state.hello.fees.min_notional_quote_units)) {
          orders.push({ side: 'buy', symbol: sym, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
    }
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
