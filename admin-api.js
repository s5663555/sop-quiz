// 主管後台與資料庫之間唯一的出入口（需登入，權限由資料庫函式再檢查一次）
import { createClient } from './vendor/supabase-js-2.120.1.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

// 連線超過 20 秒就中止，讓畫面能顯示重試
const limited = (url, opt = {}) => {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 20000);
  opt.signal?.addEventListener('abort', () => stop.abort());
  return fetch(url, { ...opt, signal: stop.signal }).finally(() => clearTimeout(timer));
};
const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { global: { fetch: limited } });
export const auth = sb.auth;

export async function rpc(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}
