export type Account = { id: string; name: string; provider: string }
export function orderMcpAccounts(accounts: Account[], accountId?: string, provider?: string): Account[] {
  const current = accounts.find(a => a.id === accountId) ?? accounts.find(a => a.provider === provider)
  return [...accounts].sort((a, b) => (a.id === current?.id ? 0 : a.provider === current?.provider ? 1 : 2) - (b.id === current?.id ? 0 : b.provider === current?.provider ? 1 : 2))
}
