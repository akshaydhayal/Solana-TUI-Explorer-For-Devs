require('dotenv').config();
const apiKey = process.env.GOLDRUSH_API_KEY;
fetch(`https://api.covalenthq.com/v1/solana-mainnet/address/3t5XMpagFYDZiHaatmKshPn5N1fBnU8z1qdWk9cSHfS5/transactions_v3/page/0/?key=${apiKey}`)
  .then(res => res.json())
  .then(json => console.log(JSON.stringify(json).slice(0, 500)))
