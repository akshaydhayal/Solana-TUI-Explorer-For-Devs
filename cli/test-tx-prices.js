require('dotenv').config();
const apiKey = process.env.GOLDRUSH_API_KEY;
const token = 'So11111111111111111111111111111111111111112';

const to   = new Date().toISOString().split('T')[0];
const from = new Date(Date.now() - 7 * 86400000).toISOString().split('T')[0];

fetch(`https://api.covalenthq.com/v1/pricing/historical_by_addresses_v2/solana-mainnet/USD/${token}/?from=${from}&to=${to}&key=${apiKey}`)
  .then(res => res.json())
  .then(json => console.log(JSON.stringify(json, null, 2).slice(0, 500)))
  .catch(err => console.error(err));
