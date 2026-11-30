const definitions = {
  site_content: "slug nav_items quienes fotos events novedades settings updated_at",
  garage_categories: "slug label active created_at",
  garage_members: "user_id status requested_at reviewed_at",
  garage_uploads: "id owner_id url provider storage_key created_at",
  garage_listings: "id owner_id title description category_slug price whatsapp images status created_at updated_at submitted_at moderated_at",
  garage_submission_events: "id owner_id created_at",
  event_registrations: "id event_id full_name email phone city notes created_at",
  page_counters: "slug total_visits updated_at",
  media_videos: "id title description storage_key video_url content_type size_bytes sha256 poster_key poster_url status published revision created_at updated_at deleted_at",
};
const jsonColumns = new Set(["nav_items", "fotos", "events", "novedades", "settings", "images"]);
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const invalid = () => Object.assign(new Error("Consulta de datos inválida."), { status: 400, code: "INVALID_QUERY" });
const q = (name) => `"${name}"`;
function responseRows(table, rows) {
  // Bigints remain strings except bounded fields consumed arithmetically by the video UI.
  return rows.map((row) => {
    if (table === "garage_listings" && row.price != null) row.price = Number(row.price);
    if (table === "media_videos") for (const key of ["size_bytes", "revision"]) if (row[key] != null) {
      const number = Number(row[key]); if (!Number.isSafeInteger(number)) throw invalid(); row[key] = number;
    }
    return row;
  });
}
export async function executeQuery(client, plan, { admin = false } = {}) {
  if (!record(plan)) throw invalid();
  if (plan.rpc) {
    if (plan.rpc !== "increment_page_visits" || !record(plan.parameters) ||
        Object.keys(plan.parameters).join() !== "page_slug" || !/^[a-z0-9-]{1,60}$/.test(plan.parameters.page_slug || "")) throw invalid();
    const { rows } = await client.query("select public.increment_page_visits($1) as value", [plan.parameters.page_slug]);
    return { data: rows[0].value, error: null, count: null };
  }
  const columns = definitions[plan.table]?.split(" ");
  if (!columns || !["select", "insert", "update", "delete", "upsert"].includes(plan.operation)) throw invalid();
  const column = (name) => { if (!columns.includes(name)) throw invalid(); return q(name); };
  const selected = plan.columns === "*" || plan.columns === undefined ? "*" : String(plan.columns).split(",").map((name) => column(name.trim())).join(",");
  const params = [], value = (v) => { params.push(v); return `$${params.length}`; };
  if (!Array.isArray(plan.filters) || plan.filters.length > 20 || !Array.isArray(plan.orders) || plan.orders.length > 3) throw invalid();
  const filters = plan.filters.map((filter) => {
    if (!record(filter)) throw invalid();
    if (filter.op === "search") {
      const match = /^title\.ilike\.(%[^%,]{1,80}%),description\.ilike\.(%[^%,]{1,80}%)$/.exec(filter.value);
      if (plan.table !== "garage_listings" || !match || match[1] !== match[2]) throw invalid();
      return `(${q("title")} ilike ${value(match[1])} or ${q("description")} ilike ${value(match[2])})`;
    }
    const name = column(filter.column);
    if (["eq", "neq", "gte"].includes(filter.op)) return `${name} ${{eq:"=",neq:"<>",gte:">="}[filter.op]} ${value(filter.value)}`;
    if (filter.op === "is" && filter.value === null) return `${name} is null`;
    if (filter.op === "in" && Array.isArray(filter.value) && filter.value.length <= 200) return filter.value.length ? `${name} in (${filter.value.map(value).join(",")})` : "false";
    throw invalid();
  });
  const where = filters.length ? ` where ${filters.join(" and ")}` : "";
  const publicContent = plan.table === "site_content" && !admin && plan.operation === "select";
  const table = `public.${q(publicContent ? "site_content_public" : plan.table)}`;
  if (plan.count !== undefined && plan.count !== "exact") throw invalid();
  if (!["many", "single", "maybeSingle"].includes(plan.cardinality)) throw invalid();
  let count = null, rows;
  if (plan.operation === "select") {
    const limit = plan.limit ?? 200, offset = plan.offset ?? 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200 || !Number.isInteger(offset) || offset < 0 || offset > 25000) throw invalid();
    if (plan.count === "exact") count = Number((await client.query(`select count(*)::text as count from ${table}${where}`, params)).rows[0].count);
    if (plan.head) return { data: null, error: null, count };
    const ordering = plan.orders.map((item) => `${column(item.column)} ${item.ascending === false ? "desc" : "asc"}`).join(",");
    rows = (await client.query(`select ${selected} from ${table}${where}${ordering ? ` order by ${ordering}` : ""} limit ${value(limit)} offset ${value(offset)}`, params)).rows;
  } else {
    if (["update", "delete"].includes(plan.operation) && !filters.length) throw invalid();
    let sql;
    if (plan.operation === "delete") sql = `delete from ${table}${where}`;
    else {
      if (!record(plan.values) || !Object.keys(plan.values).length || Object.keys(plan.values).length > columns.length) throw invalid();
      const entries = Object.entries(plan.values);
      const serialized = (key, v) => jsonColumns.has(key) ? `${value(JSON.stringify(v))}::jsonb` : value(v);
      if (plan.operation === "update") sql = `update ${table} set ${entries.map(([key,v]) => `${column(key)}=${serialized(key,v)}`).join(",")}${where}`;
      else {
        if (filters.length) throw invalid();
        sql = `insert into ${table} (${entries.map(([key]) => column(key)).join(",")}) values (${entries.map(([key,v]) => serialized(key,v)).join(",")})`;
        if (plan.operation === "upsert") {
          if (plan.table !== "garage_categories" || plan.onConflict !== "slug") throw invalid();
          const changes = entries.filter(([key]) => key !== "slug").map(([key]) => `${column(key)}=excluded.${column(key)}`);
          if (!changes.length) throw invalid();
          sql += ` on conflict (slug) do update set ${changes.join(",")}`;
        }
      }
    }
    rows = (await client.query(sql + (plan.returning ? ` returning ${selected}` : ""), params)).rows;
    if (!plan.returning) return { data: null, error: null, count: null };
  }
  rows = responseRows(plan.table, rows);
  if (plan.cardinality !== "many") {
    if (rows.length > 1 || (!rows.length && plan.cardinality === "single")) throw Object.assign(new Error("No se encontró un único registro."), { code: "PGRST116", status: 406 });
    return { data: rows[0] ?? null, error: null, count };
  }
  return { data: rows, error: null, count };
}
