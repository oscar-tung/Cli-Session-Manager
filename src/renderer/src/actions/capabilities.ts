import type { ProviderCapabilities, ProviderId } from '../../../shared/types'
import { api } from '../lib/api'
import { getState, mutate } from '../store'

/** 以 provider + cwd 為 key 的進行中能力載入，讓同時呼叫的地方共用同一次 CLI 探測。 */
const capInflight = new Map<string, Promise<ProviderCapabilities>>()

/** 每個 provider 最近一次開始載入的序號：只有最新的可以覆寫快取。 */
const capLatestSeq: Partial<Record<ProviderId, number>> = {}

/** 每個 provider 目前快取對應的 cwd（undefined 代表尚未帶 cwd 探測）。 */
const capCachedCwd: Partial<Record<ProviderId, string>> = {}

let capSeq = 0

export async function ensureCapabilities(
  p: ProviderId,
  force = false,
  cwd?: string
): Promise<ProviderCapabilities> {
  const cached = getState().capabilities[p]
  const sameCwd = !cwd || capCachedCwd[p] === cwd
  if (cached && !force && sameCwd && cached.models.length > 0) return cached

  const key = `${p}\n${cwd ?? ''}\n${force ? '1' : '0'}`
  let pending = capInflight.get(key)
  if (!pending) {
    const seq = ++capSeq
    capLatestSeq[p] = seq
    pending = api
      .getCapabilities(p, cwd, force)
      .then((cap) => {
        // 較慢的舊請求不可覆寫較新的結果（但可以填入空的快取）。
        if (capLatestSeq[p] === seq || !getState().capabilities[p]) {
          capCachedCwd[p] = cwd ?? ''
          mutate((s) => {
            s.capabilities[p] = cap
          })
        }
        return cap
      })
      .finally(() => capInflight.delete(key))
    capInflight.set(key, pending)
  }
  return pending
}
