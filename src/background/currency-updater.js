// Background currency & crypto exchange-rate updater
import { fetchJsonWithTimeout } from './http-utils.js';

const CURRENCY_URLS = [
  'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
  'https://latest.currency-api.pages.dev/v1/currencies/usd.json',
];
const CRYPTO_URL = 'https://min-api.cryptocompare.com/data/price?fsym=USD';
let isUpdating = false;

export async function fetchCurrencyRates(debugMode, currenciesList) {
  if (!currenciesList || isUpdating) return;
  isUpdating = true;

  let today = new Date();
  today = new Date(today.getTime() - today.getTimezoneOffset() * 60 * 1000);
  const dateStr = today.toISOString().split('T')[0];
  const ratesObject = {};

  try {
    let jsonObj = null;
    for (const url of CURRENCY_URLS) {
      try {
        jsonObj = await fetchJsonWithTimeout(url, {}, 5000);
        if (jsonObj && jsonObj.date && jsonObj.usd) break;
      } catch (_) {}
    }
    if (!jsonObj || !jsonObj.date || !jsonObj.usd) return;

    const val = jsonObj.usd;
    const cryptoCurrencies = [];
    for (const key of Object.keys(currenciesList)) {
      const lowerKey = key.toLowerCase();
      if (currenciesList[key].crypto === true) cryptoCurrencies.push(key);
      if (val[lowerKey] !== null && val[lowerKey] !== undefined) {
        currenciesList[key].rate = val[lowerKey];
        ratesObject[key] = val[lowerKey];
      }
    }

    if (cryptoCurrencies.length > 0) {
      try {
        const cryptoVal = await fetchJsonWithTimeout(
          `${CRYPTO_URL}&tsyms=${cryptoCurrencies.join(',')}`,
          {},
          4500
        );
        for (const currency of cryptoCurrencies) {
          if (cryptoVal[currency] !== null && cryptoVal[currency] !== undefined) {
            currenciesList[currency].rate = cryptoVal[currency];
            ratesObject[currency] = cryptoVal[currency];
          }
        }
      } catch (_) {}
    }

    if (Object.keys(ratesObject).length > 0) {
      chrome.storage.local.set({ ratesLastFetchedDate: dateStr, rates: ratesObject });
    }
    if (debugMode) console.log('SelectON updated currency rates:', Object.keys(ratesObject).length);
  } catch (error) {
    if (debugMode) console.log('SelectON currency update error:', error);
  } finally {
    isUpdating = false;
  }
}
