// =============================================
// SOLANA TERMINAL CLI — GoldRush API Layer
//   Powered by Covalent / GoldRush
//   https://goldrush.dev/docs
//
//  Endpoints used:
//   • BalanceService.getTokenBalancesForWalletAddress()  → wallet SPL token balances
//   • TransactionService.getTransactionsForAddressV3()   → wallet tx history
//   • TransactionService.getTransactionSummary()         → tx count, wallet age
//   • BalanceService.getTokenHoldersV2ForTokenAddress()  → token top holders (EVM/BEP20 chains only)
//   • PricingService.getTokenPrices()                    → historical token prices
//   • StreamingService.subscribeToNewPairs()             → live new DEX pair launches
//   • StreamingService.subscribeToPairUpdates()          → live DEX pair price/volume updates
// =============================================

'use strict';

const https = require('https');

const SOLANA_CHAIN = 'solana-mainnet';
const GR_BASE      = 'https://api.covalenthq.com';
const STREAM_URL   = 'wss://streaming.goldrushdata.com/graphql';

// ── Simple in-memory cache ────────────────────────────────
const _cache = new Map();
function cacheGet(key) {
  const entry = _cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiry) { _cache.delete(key); return null; }
  return entry.value;
}
function cacheSet(key, value, ttlMs) {
  _cache.set(key, { value, expiry: Date.now() + ttlMs });
}

// ── Generic HTTPS GET with Bearer auth ───────────────────
function grGet(path, apiKey) {
  return new Promise((resolve, reject) => {
    const url = `${GR_BASE}${path}`;
    const parsed = new URL(url);
    const opts = {
      hostname: parsed.hostname,
      path: parsed.pathname + parsed.search,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept:        'application/json',
        'User-Agent':  'SolanaTerminal/1.0',
      },
      timeout: 15000,
    };
    const req = https.get(opts, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        // follow redirect
        return resolve(grGet(res.headers.location.replace(GR_BASE, ''), apiKey));
      }
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.error) return reject(new Error(json.error_message || 'GoldRush API error'));
          resolve(json.data);
        } catch (e) {
          reject(new Error('GoldRush JSON parse error'));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('GoldRush request timeout')); });
  });
}

// ── Formatters ───────────────────────────────────────────
function fmtVol(usd) {
  if (!usd || isNaN(usd)) return '—';
  if (usd >= 1e9) return (usd / 1e9).toFixed(2) + 'B';
  if (usd >= 1e6) return (usd / 1e6).toFixed(1) + 'M';
  if (usd >= 1e3) return (usd / 1e3).toFixed(0) + 'K';
  return usd.toFixed(2);
}

// ─────────────────────────────────────────────────────────
// WALLET — SPL Token Balances via GoldRush
//   GET /v1/solana-mainnet/address/{walletAddress}/balances_v2/
// ─────────────────────────────────────────────────────────
async function fetchGRWalletBalances(walletAddress, apiKey) {
  const cacheKey = `gr_balances_${walletAddress}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const data = await grGet(
    `/v1/${SOLANA_CHAIN}/address/${walletAddress}/balances_v2/?no-spam=true`,
    apiKey
  );

  const items = data?.items || [];
  const result = {
    items: items.map(t => ({
      contract_name:           t.contract_name           || 'Unknown',
      contract_ticker_symbol:  t.contract_ticker_symbol  || '???',
      contract_address:        t.contract_address        || '',
      contract_decimals:       t.contract_decimals        ?? 9,
      balance:                 t.balance                  || '0',
      quote:                   t.quote                    ?? 0,
      quote_rate:              t.quote_rate               ?? 0,
      quote_rate_24h:          t.quote_rate_24h           ?? 0,
      type:                    t.type                     || 'cryptocurrency',
      logo_url:                t.logo_url                 || '',
      is_spam:                 t.is_spam                  || false,
    })),
    chain_name: data?.chain_name || SOLANA_CHAIN,
    address:    data?.address    || walletAddress,
  };

  cacheSet(cacheKey, result, 30_000);
  return result;
}

// ─────────────────────────────────────────────────────────
// TRANSACTIONS via GoldRush
//   GET /v1/solana-mainnet/address/{walletAddress}/transactions_v2/
// ─────────────────────────────────────────────────────────
async function fetchGRTransactions(walletAddress, apiKey, page = 0) {
  const cacheKey = `gr_txns_${walletAddress}_${page}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  try {
    const data = await grGet(
      `/v1/${SOLANA_CHAIN}/address/${walletAddress}/transactions_v3/page/${page}/`,
      apiKey
    );
    const items = data?.items || [];
    const result = {
      items: items.map(tx => ({
        tx_hash:        tx.tx_hash        || '',
        block_signed_at: tx.block_signed_at || '',
        from_address:   tx.from_address   || '',
        to_address:     tx.to_address     || '',
        value:          tx.value          || '0',
        fees_paid:      tx.fees_paid      || '0',
        gas_spent:      tx.gas_spent      || '0',
        successful:     tx.successful     ?? true,
        log_events:     (tx.log_events || []).map(e => ({
          sender_name:    e.sender_name    || '',
          sender_address: e.sender_address || '',
          decoded:        e.decoded        || null,
        })),
      })),
      pagination: data?.pagination || { total_count: items.length },
    };
    cacheSet(cacheKey, result, 15_000);
    return result;
  } catch (e) {
    // Solana tx endpoint may return 501 for some wallets — return empty gracefully
    if (e.message?.includes('not currently supported') || e.message?.includes('501')) {
      return { items: [], pagination: { total_count: 0 } };
    }
    throw e;
  }
}

// ─────────────────────────────────────────────────────────
// TRANSACTION SUMMARY
//   GET /v1/solana-mainnet/address/{walletAddress}/transactions_summary/
// ─────────────────────────────────────────────────────────
async function fetchGRTransactionSummary(walletAddress, apiKey) {
  const cacheKey = `gr_txsummary_${walletAddress}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  try {
    const data = await grGet(
      `/v1/${SOLANA_CHAIN}/address/${walletAddress}/transactions_summary/`,
      apiKey
    );
    const item = (data?.items || [])[0] || {};
    const result = {
      total_count:           item.total_count || 0,
      earliest_transaction:  item.earliest_transaction || null,
      latest_transaction:    item.latest_transaction   || null,
    };
    cacheSet(cacheKey, result, 300_000);
    return result;
  } catch {
    return { total_count: 0, earliest_transaction: null, latest_transaction: null };
  }
}

// ─────────────────────────────────────────────────────────
// TOKEN PRICES — historical
//   GET /v1/pricing/historical_by_addresses_v2/solana-mainnet/USD/{tokenAddress}/
// ─────────────────────────────────────────────────────────
async function fetchGRTokenPrices(tokenAddress, apiKey, days = 7) {
  const cacheKey = `gr_prices_${tokenAddress}_${days}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const to   = new Date().toISOString().split('T')[0];
  const from = new Date(Date.now() - days * 86400000).toISOString().split('T')[0];

  try {
    const data = await grGet(
      `/v1/pricing/historical_by_addresses_v2/${SOLANA_CHAIN}/USD/${tokenAddress}/?from=${from}&to=${to}`,
      apiKey
    );
    const result = Array.isArray(data) ? data : [];
    cacheSet(cacheKey, result, 300_000);
    return result;
  } catch {
    return [];
  }
}

// ─────────────────────────────────────────────────────────
// SOL SPOT PRICE — from GoldRush pricing endpoint
// Token address: So11111111111111111111111111111111111111112
// ─────────────────────────────────────────────────────────
async function fetchGRSolPrice(apiKey) {
  const cacheKey = 'gr_sol_spot';
  const cached = cacheGet(cacheKey);
  if (cached !== null) return cached;

  try {
    const SOL_MINT = 'So11111111111111111111111111111111111111112';
    const prices   = await fetchGRTokenPrices(SOL_MINT, apiKey, 2);
    const items    = prices?.[0]?.items || [];
    if (items.length > 0) {
      const latest = items[items.length - 1].price;
      cacheSet(cacheKey, latest, 60_000);
      return latest;
    }
  } catch {}
  return null; // caller falls back to DexScreener
}

// ─────────────────────────────────────────────────────────
// TOKEN HOLDERS via GoldRush
//   NOTE: getTokenHoldersV2ForTokenAddress is only available
//   on EVM foundational chains (eth-mainnet, matic, etc.) —
//   NOT on solana-mainnet.
//   For Solana tokens we fall back to Solana RPC
//   getTokenLargestAccounts (which is already in api.js).
//   This function is exported for completeness but is a no-op
//   on Solana.
// ─────────────────────────────────────────────────────────
async function fetchGRTokenHolders(tokenAddress, apiKey, chain = 'eth-mainnet') {
  const cacheKey = `gr_holders_${chain}_${tokenAddress}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  try {
    const data = await grGet(
      `/v1/${chain}/tokens/${tokenAddress}/token_holders_v2/?page-size=100`,
      apiKey
    );
    const result = {
      items: (data?.items || []).map(h => ({
        address:              h.address               || '',
        balance:              h.balance               || '0',
        total_supply:         h.total_supply          || '0',
        percent_of_total_supply: h.total_supply && h.balance
          ? (parseFloat(h.balance) / parseFloat(h.total_supply)) * 100
          : 0,
        balance_quote: 0,
      })),
      pagination: data?.pagination || {},
    };
    cacheSet(cacheKey, result, 60_000);
    return result;
  } catch {
    return { items: [], pagination: {} };
  }
}

// ─────────────────────────────────────────────────────────
// ADDRESS ACTIVITY — chains where this wallet has been active
//   GET /v1/address/{walletAddress}/activity/
// ─────────────────────────────────────────────────────────
async function fetchGRAddressActivity(walletAddress, apiKey) {
  const cacheKey = `gr_activity_${walletAddress}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  try {
    const data = await grGet(`/v1/address/${walletAddress}/activity/`, apiKey);
    const result = { items: data?.items || [] };
    cacheSet(cacheKey, result, 300_000);
    return result;
  } catch {
    return { items: [] };
  }
}

// ─────────────────────────────────────────────────────────
// FULL WALLET DATA — enriched with GoldRush
//   Replaces the Solana RPC + DexScreener combo in api.js
//   for the wallet panel.
//
//   Data sources:
//   • SPL balances          → GoldRush balances_v2
//   • Transaction history   → GoldRush transactions_v2
//   • Transaction summary   → GoldRush transactions_summary
// ─────────────────────────────────────────────────────────
async function fetchGRFullWallet(walletAddress, apiKey) {
  const [balancesRes, txRes, summaryRes] = await Promise.allSettled([
    fetchGRWalletBalances(walletAddress, apiKey),
    fetchGRTransactions(walletAddress, apiKey, 0),
    fetchGRTransactionSummary(walletAddress, apiKey),
  ]);

  const balancesData = balancesRes.status === 'fulfilled' ? balancesRes.value : { items: [] };
  const txData       = txRes.status       === 'fulfilled' ? txRes.value       : { items: [] };
  const summary      = summaryRes.status  === 'fulfilled' ? summaryRes.value  : {};

  const tokens = (balancesData.items || []).filter(t => !t.is_spam);

  // Build holdings sorted by USD value
  const holdings = tokens
    .filter(t => parseFloat(t.balance) > 0)
    .map(t => {
      const decimals = t.contract_decimals ?? 9;
      const rawAmt   = parseFloat(t.balance) / Math.pow(10, decimals);
      const value    = t.quote ?? 0;
      const display  = rawAmt >= 1e6
        ? (rawAmt / 1e6).toFixed(2) + 'M'
        : rawAmt >= 1e3
        ? (rawAmt / 1e3).toFixed(2) + 'K'
        : rawAmt.toFixed(4);
      return {
        token:  t.contract_ticker_symbol || '???',
        amount: display,
        value,
        pct:    0,
        change: t.quote_rate && t.quote_rate_24h
          ? ((t.quote_rate - t.quote_rate_24h) / (t.quote_rate_24h || 1)) * 100
          : 0,
      };
    })
    .sort((a, b) => b.value - a.value);

  const totalValue = holdings.reduce((s, h) => s + h.value, 0);
  holdings.forEach(h => {
    h.pct = totalValue > 0 ? parseFloat((h.value / totalValue * 100).toFixed(1)) : 0;
  });

  // Build recent transactions
  const recentTxns = (txData.items || []).slice(0, 10).map(tx => {
    const events  = tx.log_events || [];
    const decoded = events.find(e => e.decoded)?.decoded;
    let type      = 'TX';
    if (decoded?.name) {
      const n = decoded.name.toLowerCase();
      if (n.includes('swap'))    type = 'SWAP';
      else if (n.includes('transfer')) type = 'TRANSFER';
      else if (n.includes('stake'))    type = 'STAKE';
      else                             type = decoded.name.toUpperCase().slice(0, 8);
    }
    const protocol = events.find(e => e.sender_name)?.sender_name || '';
    return {
      time:     tx.block_signed_at
        ? new Date(tx.block_signed_at).toLocaleTimeString('en-US', { hour12: false })
        : '—',
      type,
      from:     (tx.from_address || '').slice(0, 6) + '...',
      to:       protocol || (tx.to_address || '').slice(0, 6) + '...',
      status:   tx.successful ? 'CONFIRMED' : 'FAILED',
      sig:      (tx.tx_hash || '').slice(0, 6) + '...' + (tx.tx_hash || '').slice(-4),
    };
  });

  // Wallet age from summary
  let walletAge = '—';
  let firstActive = '—';
  let lastActive = '—';
  if (summary.earliest_transaction?.block_signed_at) {
    const d = new Date(summary.earliest_transaction.block_signed_at);
    firstActive = d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    const days = Math.round((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24));
    walletAge = `${days} days`;
  }
  if (summary.latest_transaction?.block_signed_at) {
    const d = new Date(summary.latest_transaction.block_signed_at);
    lastActive = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  const shortAddr = walletAddress.slice(0, 6) + '...' + walletAddress.slice(-4);

  return {
    address:     shortAddr,
    fullAddress: walletAddress,
    totalValue,
    pnl:         { day: 0, dayPct: 0, month: 0, monthPct: 0 },
    holdings,
    recentTxns,
    walletAge,
    firstActive,
    lastActive,
    txCount:     summary.total_count || 0,
    dataSource:  'GoldRush',
  };
}

// ─────────────────────────────────────────────────────────
// LIVE DEX STREAMING via GoldRush Streaming API
//   WebSocket: wss://streaming.goldrushdata.com/graphql
//
//   Subscriptions:
//   • newPairs         → NEW token launches on Solana DEXes
// ─────────────────────────────────────────────────────────

function buildGqlMessage(id, type, payload) {
  return JSON.stringify({ id, type, payload });
}

/**
 * Subscribe to GoldRush Streaming API with raw WebSocket.
 * Returns a cleanup() function.
 *
 * @param {string} apiKey
 * @param {string} query       - GraphQL subscription query string
 * @param {object} variables
 * @param {function} onData    - called with the data payload on each event
 * @param {function} onError   - called on error/close
 */
function grStreamSubscribe(apiKey, query, variables, onData, onError) {
  let ws = null;
  let closed = false;
  let pingInterval = null;

  function connect() {
    if (closed) return;
    try {
      const WebSocket = require('ws');
      ws = new WebSocket(STREAM_URL, ['graphql-transport-ws']);

      ws.on('open', () => {
        // Send connection_init with API key
        ws.send(JSON.stringify({
          type:    'connection_init',
          payload: { GOLDRUSH_API_KEY: apiKey },
        }));
      });

      ws.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(raw.toString()); } catch { return; }

        switch (msg.type) {
          case 'connection_ack':
            // Start subscription
            ws.send(buildGqlMessage('sub1', 'subscribe', { query, variables }));
            // Keep-alive ping every 20s
            pingInterval = setInterval(() => {
              if (ws.readyState === WebSocket.OPEN) ws.ping();
            }, 20_000);
            break;

          case 'next':
            if (msg.payload?.data) onData(msg.payload.data);
            break;

          case 'error':
            onError?.(new Error(JSON.stringify(msg.payload)));
            break;

          case 'complete':
            break;

          case 'ping':
            ws.send(JSON.stringify({ type: 'pong' }));
            break;
        }
      });

      ws.on('error', (err) => {
        onError?.(err);
      });

      ws.on('close', () => {
        clearInterval(pingInterval);
        // Reconnect after 3s unless intentionally closed
        if (!closed) setTimeout(connect, 3000);
      });
    } catch (e) {
      onError?.(e);
    }
  }

  connect();

  return function cleanup() {
    closed = true;
    clearInterval(pingInterval);
    if (ws) { try { ws.close(); } catch {} }
  };
}

/**
 * Subscribe to new Solana DEX pair launches.
 * Supported Solana DEX protocols per the GoldRush streaming docs:
 *   RAYDIUM_AMM, RAYDIUM_CLMM, ORCA_WHIRLPOOL, METEORA_DLMM, METEORA_POOLS
 */
function grSubscribeNewPairs(apiKey, onData, onError) {
  const query = `
    subscription {
      newPairs(chain_name: SOLANA_MAINNET, protocols: [RAYDIUM_AMM, RAYDIUM_CLMM, ORCA_WHIRLPOOL, METEORA_DLMM]) {
        chain_name
        protocol
        pair_address
        tx_hash
        block_signed_at
        liquidity
        market_cap
        quote_rate_usd
        base_token {
          contract_address
          contract_name
          contract_ticker_symbol
        }
        quote_token {
          contract_address
          contract_name
          contract_ticker_symbol
        }
      }
    }
  `;

  return grStreamSubscribe(
    apiKey,
    query,
    {},
    (data) => {
      const pairs = Array.isArray(data.newPairs) ? data.newPairs : [data.newPairs];
      pairs.filter(Boolean).forEach(p => {
        onData({
          pairAddress:  p.pair_address    || '',
          token0Symbol: p.base_token?.contract_ticker_symbol  || '???',
          token1Symbol: p.quote_token?.contract_ticker_symbol || '???',
          priceUsd:     parseFloat(p.quote_rate_usd || 0),
          volume24h:    0,
          chainName:    'solana-mainnet',
          dexName:      p.protocol        || 'Unknown',
          lastUpdatedAt: p.block_signed_at || new Date().toISOString(),
          liquidity:    parseFloat(p.liquidity || 0),
          marketCap:    parseFloat(p.market_cap || 0),
          isNew:        true,
        });
      });
    },
    onError
  );
}

// ─────────────────────────────────────────────────────────
// LIVE DEX SWAPS via GoldRush Streaming API (updatePairs)
//   Tracks all activity hitting specific pairs
// ─────────────────────────────────────────────────────────
function grSubscribePairUpdates(apiKey, pairAddresses, onData, onError) {
  const addrsStr = JSON.stringify(pairAddresses);
  const query = `
    subscription {
      ohlcvCandlesForPair(
        chain_name: SOLANA_MAINNET,
        pair_addresses: ${addrsStr},
        interval: ONE_MINUTE,
        timeframe: ONE_HOUR,
        limit: 1
      ) {
        pair_address
        close
        volume
        volume_usd
        base_token { contract_ticker_symbol }
        quote_token { contract_ticker_symbol }
      }
    }
  `;

  return grStreamSubscribe(
    apiKey,
    query,
    {},
    (data) => {
      const pairs = Array.isArray(data.ohlcvCandlesForPair) ? data.ohlcvCandlesForPair : [data.ohlcvCandlesForPair];
      pairs.filter(Boolean).forEach(p => {
        const symbol = `${p.base_token?.contract_ticker_symbol || '?'}/${p.quote_token?.contract_ticker_symbol || '?'}`;
        const volUsd = p.volume_usd || 0;
        
        // Skip empty volume candles
        if (volUsd === 0) return;

        onData({
          type: 'SWAP',
          source: 'GoldRush',
          text: `PAIR VOL  ${symbol.padEnd(14)} @ $${(p.close || 0).toPrecision(4)} | Vol: $${fmtVol(volUsd)}  [${p.pair_address.slice(0, 6)}...]`,
          time: new Date(),
        });
      });
    },
    onError
  );
}

// ─────────────────────────────────────────────────────────
// OHLCV CANDLES STREAM via GoldRush Streaming API
//   subscription: ohlcvCandlesForToken
//   Replaces GeckoTerminal for real-time price chart data
//   in the Token section (F3).
//   interval: ONE_MINUTE | FIVE_MINUTES | ONE_HOUR | ONE_DAY
//   timeframe: ONE_HOUR | SIX_HOURS | ONE_DAY | ONE_WEEK
// ─────────────────────────────────────────────────────────
function grSubscribeOHLCV(apiKey, tokenAddresses, interval, timeframe, onData, onError) {
  // Map our UI timeframe strings to GoldRush enum values
  const intervalMap = {
    '5M':  'FIVE_MINUTES',
    '1H':  'ONE_HOUR',
    '1D':  'ONE_DAY',
  };
  const timeframeMap = {
    '5M':  'ONE_HOUR',
    '1H':  'ONE_DAY',
    '1D':  'ONE_WEEK',
  };

  const gqlInterval  = intervalMap[interval]  || 'ONE_HOUR';
  const gqlTimeframe = timeframeMap[timeframe] || 'ONE_DAY';

  const addrsStr = JSON.stringify(tokenAddresses);

  const query = `
    subscription {
      ohlcvCandlesForToken(
        chain_name: SOLANA_MAINNET
        token_addresses: ${addrsStr}
        interval: ${gqlInterval}
        timeframe: ${gqlTimeframe}
        limit: 50
      ) {
        timestamp
        open
        high
        low
        close
        volume
        volume_usd
        quote_rate
        quote_rate_usd
        pair_address
        base_token {
          contract_ticker_symbol
          contract_name
        }
        quote_token {
          contract_ticker_symbol
        }
      }
    }
  `;

  return grStreamSubscribe(
    apiKey,
    query,
    {},
    (data) => {
      const candles = Array.isArray(data.ohlcvCandlesForToken)
        ? data.ohlcvCandlesForToken
        : [data.ohlcvCandlesForToken];

      candles.filter(Boolean).forEach(c => {
        onData({
          timestamp: c.timestamp,
          open:      parseFloat(c.open  || 0),
          high:      parseFloat(c.high  || 0),
          low:       parseFloat(c.low   || 0),
          close:     parseFloat(c.close || 0),
          volume:    parseFloat(c.volume     || 0),
          volumeUsd: parseFloat(c.volume_usd || 0),
          price:     parseFloat(c.quote_rate_usd || c.close || 0),
          symbol:    c.base_token?.contract_ticker_symbol || '?',
          name:      c.base_token?.contract_name || '',
          pair:      c.pair_address || '',
        });
      });
    },
    onError
  );
}

// ─────────────────────────────────────────────────────────
// LARGE SWAP / TOKEN UPDATE STREAM via GoldRush
//   subscription: updateTokens
//   Feeds the LIVE section with high-value token activity
// ─────────────────────────────────────────────────────────
function grSubscribeUpdateTokens(apiKey, tokenAddresses, onData, onError) {
  const addrsStr = JSON.stringify(tokenAddresses);

  const query = `
    subscription {
      updateTokens(
        chain_name: SOLANA_MAINNET
        token_addresses: ${addrsStr}
      ) {
        contract_address
        contract_ticker_symbol
        contract_name
        quote_rate
        quote_rate_usd
      }
    }
  `;

  return grStreamSubscribe(
    apiKey,
    query,
    {},
    (data) => {
      const tokens = Array.isArray(data.updateTokens)
        ? data.updateTokens
        : [data.updateTokens];

      tokens.filter(Boolean).forEach(t => {
        const price = parseFloat(t.quote_rate_usd || t.quote_rate || 0);
        const sym = t.contract_ticker_symbol || '???';

        onData({
          type: 'UPDATE',
          source: 'GoldRush',
          symbol: sym,
          price,
          text: `UPDATE    ${sym.padEnd(8)} $${price.toPrecision(4)}`,
          time: new Date(),
        });
      });
    },
    onError
  );
}

module.exports = {
  // Wallet & portfolio
  fetchGRWalletBalances,
  fetchGRTransactions,
  fetchGRTransactionSummary,
  fetchGRFullWallet,

  // Pricing
  fetchGRTokenPrices,
  fetchGRSolPrice,

  // Token holders (EVM chains)
  fetchGRTokenHolders,

  // Address cross-chain activity
  fetchGRAddressActivity,

  // Live DEX streaming
  grSubscribeNewPairs,
  grSubscribePairUpdates,
  grSubscribeOHLCV,
  grSubscribeUpdateTokens,

  // Helpers
  SOLANA_CHAIN,
  fmtVol,
};

