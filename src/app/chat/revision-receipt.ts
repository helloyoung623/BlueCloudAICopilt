// 未收到明确 PUT 回执时，在下一次写入前用同一账号、同一资源的完整快照核验。
// 比较 JSON 内容而非对象键顺序，数组顺序仍有意义。只保留本次未决差量。
function canonical(json: string): string {
  return JSON.stringify(JSON.parse(json), (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

export class RevisionReceipt<Id extends string | number> {
  private pending?: { revision: number; upserts: Map<Id, string>; deletes: Id[]; rejected?: boolean };

  begin(revision: number, rows: { id: Id }[], deletes: Id[]) {
    this.pending = { revision, upserts: new Map(rows.map(row => [row.id, JSON.stringify(row)])), deletes };
  }

  rejectConflict() {
    if (this.pending) this.pending.rejected = true;
  }

  confirm(base: Map<Id, string>) {
    const pending = this.pending!;
    pending.upserts.forEach((json, id) => base.set(id, json));
    pending.deletes.forEach(id => base.delete(id));
    this.pending = undefined;
    return pending.revision + 1;
  }

  async reconcile(base: Map<Id, string>, read: () => Promise<{ revision: number; rows: { id: Id }[] }>) {
    const pending = this.pending;
    if (!pending) return "clear";
    // 409 已明确拒绝本次写入。只在读回完全相同的下一版本时认领并发成功。
    const snapshot = await read().catch(error => {
      if (pending.rejected) return null;
      throw error;
    });
    if (!snapshot) return "conflict";
    const expected = new Map(base);
    const committed = snapshot.revision === pending.revision + 1;
    if (committed) {
      pending.upserts.forEach((json, id) => expected.set(id, json));
      pending.deletes.forEach(id => expected.delete(id));
    } else if (pending.rejected || snapshot.revision !== pending.revision) return "conflict";
    if (snapshot.rows.length !== expected.size) return "conflict";
    for (const row of snapshot.rows) {
      const json = expected.get(row.id);
      if (!json || canonical(json) !== canonical(JSON.stringify(row))) return "conflict";
      expected.delete(row.id);
    }
    if (committed) return this.confirm(base);
    this.pending = undefined;
    return "unchanged";
  }
}
