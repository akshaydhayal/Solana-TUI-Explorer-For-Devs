require('dotenv').config();
const apiKey = process.env.GOLDRUSH_API_KEY;
const address = '3t5XMpagFYDZiHaatmKshPn5N1fBnU8z1qdWk9cSHfS5';

fetch(`https://api.covalenthq.com/v1/solana-mainnet/address/${address}/transactions_summary/?key=${apiKey}`)
  .then(res => res.json())
  .then(json => console.log(JSON.stringify(json, null, 2)))
  .catch(err => console.error(err));
