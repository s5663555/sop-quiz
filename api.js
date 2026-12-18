// 作答頁與資料庫之間唯一的出入口：直接呼叫資料庫函式，不依賴外部程式庫
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

export async function rpc(fn, args = {}, ms = 15000) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), ms);
  let res, data;
  try {
    res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: 'POST', headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal: stop.signal,
    });
    data = await res.json();
  } catch (e) {
    throw new Error(stop.signal.aborted ? '連線逾時' : res ? `伺服器回應異常 ${res.status}` : '連不上伺服器');
  } finally { clearTimeout(timer); }
  if (!res.ok) throw new Error(data?.message || `伺服器回應異常 ${res.status}`);
  return data;
}
