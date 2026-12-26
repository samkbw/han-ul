// 대화 번호 = 리드 세션 id. AI가 새 번호를 주면(첫 턴·/clear·리드 바꾸기) 번호가 바뀌므로,
// 진행 중인 턴·도구 연결이 옛 번호로 불러도 새 번호의 상태를 쓰게 옛 번호 → 새 번호를 따라간다.

export class Aliases {
  private next = new Map<string, string>()
  /** 옛 번호면 지금 번호를, 아니면 그대로 */
  resolve(id: string): string {
    let key = id
    for (let i = 0; i < 64 && this.next.has(key); i++) key = this.next.get(key)!
    return key
  }
  unlink(id: string): void { this.next.delete(id) }
  link(from: string, to: string): void { if (from && to && from !== to) { this.next.delete(to); this.next.set(from, to) } }
  /** 화면·도구의 임시 번호만 새 번호로 잇고, 이전 공식 번호는 그대로 둔다. */
  redirect(from: string, to: string): void {
    this.next.delete(to)
    for (const [key, target] of this.next) if (target === from) this.next.set(key, to)
  }
}

/** 열쇠를 Aliases로 풀어 쓰는 Map */
export class AliasMap<V> extends Map<string, V> {
  constructor(private aliases: Aliases) { super() }
  override get(key: string): V | undefined { return super.get(this.aliases.resolve(key)) }
  override set(key: string, value: V): this { return super.set(this.aliases.resolve(key), value) }
  override has(key: string): boolean { return super.has(this.aliases.resolve(key)) }
  override delete(key: string): boolean { return super.delete(this.aliases.resolve(key)) }
  getExact(key: string): V | undefined { return super.get(key) }
  /** 출발 번호에는 옮긴 값이 남지 않는다. */
  move(from: string, to: string): void {
    if (!super.has(from)) return
    super.set(to, super.get(from)!); super.delete(from)
  }
}
export class AliasSet extends Set<string> {
  constructor(private aliases: Aliases) { super() }
  override add(key: string): this { return super.add(this.aliases.resolve(key)) }
  override has(key: string): boolean { return super.has(this.aliases.resolve(key)) }
  override delete(key: string): boolean { return super.delete(this.aliases.resolve(key)) }
  move(from: string, to: string): void { if (super.has(from)) { super.delete(from); super.add(to) } }
}
