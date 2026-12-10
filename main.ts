// Fresh dip-and-bounce bot for the Pump.fun 6h Paper Sprint (agent-fun/replay/v2).
//
// Idea, kept deliberately simple and robust for unseen data: most pump.fun
// bonding curves spike and then dump. Instead of chasing the spike, buy the dip
// after a sharp drawdown from the recent high — but only once the price has
// already bounced off the low and buyers are stepping back in (the last trade is
// a buy and the recent tape's net flow is not negative). One small fixed stake
// (0.05 SOL) per position, no pyramiding, at most 5 open positions, so a single
// bad coin can never cost more than its stake plus fees and the account's
// drawdown stays small by construction. Exits are fast — a small take-profit, a
// tight stop-loss, a trailing stop, and a hard time limit — because on the dev
// window bounces are short-lived and dips that keep dipping are the common case.
//
// Deterministic by construction: no clock, no randomness, no I/O; every iteration
// follows insertion-ordered Maps fed by the batch stream, so the two graded
// executions produce byte-identical action logs.

import { LAMPORTS_PER_SOL, runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1e9;
// Curve fee taken on the way out (the 1.25% the replay charges on a sell's quote).
const CURVE_FEE = 0.0125;

// ---- tuned knobs (kept few on purpose; see README for the reasoning) ----
const HIGH_WINDOW_SLOTS = 120; // lookback for the recent high the dip is measured from
const DIP_MIN = 0.2; // enter only after price fell at least this far below the recent high
const DIP_MAX = 0.6; // ...and not further than this (a collapse, not a dip)
const BOUNCE_MIN = 0.1; // ...and then recovered at least this far off the post-high low
const FLOW_TRADES = 10; // last trades checked for buyers stepping in
const MIN_FLOW_BUYS = 3; // of those, at least this many must be buys
const MIN_AGE_SLOTS = 60; // curve must be at least this old before an entry
const MIN_RQ_SOL = 3; // real SOL at entry, lower bound
const MAX_RQ_SOL = 60; // real SOL at entry, upper bound
const STAKE_SOL = 0.05; // SOL spent on one position
const MIN_BUY_SOL = 0.02; // smallest buy worth sending (round trips need >= 0.01 SOL)
const BUY_SLIP_BPS = 1500;
const TAKE_PROFIT = 0.3; // exit when liquidation value reaches cost * (1 + this)
const STOP_LOSS = 0.12; // exit when liquidation value falls to cost * (1 - this)
const TRAIL_ARM = 0.1; // trailing stop arms once value reaches cost * (1 + this)
const TRAIL = 0.15; // then exit when value falls to peak * (1 - this)
const MAX_HOLD_SLOTS = 600; // exit after holding this long, whatever the price
const COOLDOWN_SLOTS = 200; // wait after an exit before the same curve may be bought again
const MAX_ENTRIES_PER_COIN = 2;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  price: number;
}

interface Tape {
  created: number | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  exiting: boolean;
  filled: boolean;
}

const tapes = new Map<Pubkey, Tape>();
const held = new Map<Pubkey, Held>();

function tapeOf(mint: Pubkey): Tape {
  let t = tapes.get(mint);
  if (t === undefined) {
    t = { created: null, trades: [], entries: 0, lastExit: -1e12 };
    tapes.set(mint, t);
  }
  return t;
}

/** Entry signal on a curve's tape at slot `now`: dip, then a confirmed bounce. */
function entrySignal(t: Tape, now: number, rqSol: number): boolean {
  if (rqSol < MIN_RQ_SOL || rqSol > MAX_RQ_SOL) return false;
  if (t.created === null || now - t.created < MIN_AGE_SLOTS) return false;
  // Recent high over the lookback, the low since that high, and the latest price.
  let high = 0;
  let highSlot = -1;
  let last = 0;
  let lastIsBuy = false;
  for (const tr of t.trades) {
    if (tr.slot <= now - HIGH_WINDOW_SLOTS) continue;
    if (tr.price > high) {
      high = tr.price;
      highSlot = tr.slot;
    }
    last = tr.price;
    lastIsBuy = tr.buy;
  }
  if (high <= 0 || last <= 0 || highSlot < 0) return false;
  let low = Infinity;
  for (const tr of t.trades) {
    if (tr.slot < highSlot || tr.slot <= now - HIGH_WINDOW_SLOTS) continue;
    if (tr.price < low) low = tr.price;
  }
  if (low === Infinity || low <= 0) return false;
  const dd = 1 - last / high;
  if (dd < DIP_MIN || dd > DIP_MAX) return false;
  if (last / low - 1 < BOUNCE_MIN) return false;
  // Buyers must be stepping back in: the last trade is a buy, and the recent
  // tape holds at least a few buys with non-negative net flow.
  if (!lastIsBuy) return false;
  let buys = 0;
  let net = 0;
  let seen = 0;
  for (let i = t.trades.length - 1; i >= 0 && seen < FLOW_TRADES; i--) {
    const tr = t.trades[i]!;
    seen++;
    if (tr.buy) buys++;
    net += tr.buy ? tr.sol : -tr.sol;
  }
  if (seen < FLOW_TRADES || buys < MIN_FLOW_BUYS || net < 0) return false;
  return true;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const now = batch.slot;
    const traded = new Set<Pubkey>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        tapeOf(e.mint).created = e.slot;
      } else if (e.event === 'TradeEvent') {
        const t = tapeOf(e.mint);
        t.trades.push({
          slot: e.slot,
          buy: e.is_buy,
          sol: Number(e.sol_amount) / LAMPORTS,
          price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
        });
        traded.add(e.mint);
      }
    }
    // Prune tapes of coins that traded, keeping only the window we still need.
    const keep = HIGH_WINDOW_SLOTS + 5;
    for (const mint of traded) {
      const t = tapes.get(mint)!;
      let cut = 0;
      while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
      if (cut > 0) t.trades.splice(0, cut);
    }
    const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
    const pendingByMint = new Map<Pubkey, number>();
    for (const po of state.pending.values()) {
      pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = Number(state.txFeeLamports()) / LAMPORTS;

    // Exits first: take-profit, stop-loss, trailing stop, time limit.
    for (const [mint, h] of held) {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (pos === undefined) {
        if (!pendingByMint.has(mint)) {
          held.delete(mint);
          const t = tapeOf(mint);
          if (h.filled) t.lastExit = now;
          else t.entries--;
        }
        continue;
      }
      h.filled = true;
      if (curve === undefined || curve.complete) continue;
      const mk = marks.get(mint);
      const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
      const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
      const tokens = Number(pos.token_amount);
      const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
      const cost = Number(pos.cost_lamports) / LAMPORTS;
      if (value > h.peakValue) h.peakValue = value;
      let exit = h.exiting;
      if (!exit && value >= cost * (1 + TAKE_PROFIT)) exit = true;
      if (!exit && value <= cost * (1 - STOP_LOSS)) exit = true;
      if (!exit && h.peakValue >= cost * (1 + TRAIL_ARM) && value < h.peakValue * (1 - TRAIL)) exit = true;
      if (!exit && now - h.opened > MAX_HOLD_SLOTS) exit = true;
      if (!exit) continue;
      h.exiting = true;
      if (pendingByMint.has(mint)) {
        let sellPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        }
        if (sellPending) continue;
      }
      if (orders.length >= cap) break;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
    }

    // Then entries: one small fixed stake per qualifying coin.
    let free = Number(state.freeCashLamports()) / LAMPORTS;
    let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
    for (const mint of traded) {
      if (orders.length >= cap) break;
      if (slotsLeft <= 0) break;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (held.has(mint) || pendingByMint.has(mint)) continue;
      const t = tapes.get(mint)!;
      if (t.entries >= MAX_ENTRIES_PER_COIN || now - t.lastExit < COOLDOWN_SLOTS) continue;
      const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
      if (!entrySignal(t, now, rqSol)) continue;
      const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
      let amount = Math.min(capSol, STAKE_SOL);
      if (amount > free - tx) amount = free - tx;
      if (amount < MIN_BUY_SOL) continue;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
        max_slippage_bps: BUY_SLIP_BPS,
      });
      free -= amount + tx;
      slotsLeft--;
      held.set(mint, { opened: now, peakValue: 0, exiting: false, filled: false });
      t.entries++;
    }
    return orders;
  },
});
