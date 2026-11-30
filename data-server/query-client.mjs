// The small PostgREST-compatible surface used by the existing routes. No SQL is sent over HTTP.
export function createQueryClient(transport) {
  return {
    from(table) {
      const plan = { table, operation: "select", filters: [], orders: [], cardinality: "many" };
      let execution;
      const builder = {
        select(columns = "*", options = {}) { plan.columns = columns; plan.returning = true; plan.count = options.count; plan.head = options.head === true; return builder; },
        insert(values) { plan.operation = "insert"; plan.values = values; return builder; },
        update(values) { plan.operation = "update"; plan.values = values; return builder; },
        upsert(values, options = {}) { plan.operation = "upsert"; plan.values = values; plan.onConflict = options.onConflict; return builder; },
        delete() { plan.operation = "delete"; return builder; },
        eq(column, value) { plan.filters.push({ op: "eq", column, value }); return builder; },
        neq(column, value) { plan.filters.push({ op: "neq", column, value }); return builder; },
        gte(column, value) { plan.filters.push({ op: "gte", column, value }); return builder; },
        is(column, value) { plan.filters.push({ op: "is", column, value }); return builder; },
        in(column, value) { plan.filters.push({ op: "in", column, value }); return builder; },
        or(value) { plan.filters.push({ op: "search", value }); return builder; },
        order(column, options = {}) { plan.orders.push({ column, ascending: options.ascending !== false }); return builder; },
        limit(value) { plan.limit = value; return builder; },
        range(from, to) { plan.offset = from; plan.limit = to - from + 1; return builder; },
        single() { plan.cardinality = "single"; return builder; },
        maybeSingle() { plan.cardinality = "maybeSingle"; return builder; },
        then(resolve, reject) { execution ??= Promise.resolve().then(() => transport(plan)); return execution.then(resolve, reject); },
      };
      return builder;
    },
    rpc(name, parameters) { return transport({ rpc: name, parameters }); },
  };
}
