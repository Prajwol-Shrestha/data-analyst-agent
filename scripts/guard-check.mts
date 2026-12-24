// Every query here must get the right verdict from the guard. No DB needed.
// pnpm tsx scripts/guard-check.mts
import { checkSql } from "../lib/guard";

const allow = [
  "select * from data",
  "SELECT region, sum(revenue) FROM data GROUP BY 1 ORDER BY 2 DESC",
  "with t as (select * from data where paid = 'true') select count(*) from t",
  "select * from data where units > (select avg(units) from data)",
  "select region from data union all select product from data",
  "select date_trunc('month', order_date::date) m, count(*) from data group by 1",
  "select * from generate_series(1, 3)",
  "select c.segment, count(*) from orders o left join customers c on c.customer_id = o.customer group by 1",
  "select 1; -- trailing comment",
  "/* leading comment */ select 1",
  // The parser writes these as pg_catalog.extract / trim / substring / overlay.
  "select extract(year from order_date::date), trim(region), substring(product from 1 for 3) from data",
  "select overlay(region placing 'x' from 1 for 1) from data",
];

const reject = [
  "set role ds_other_ro",
  "reset role",
  "select set_config('role', 'ds_other_ro', true)",
  "select PG_CATALOG.Set_Config('role', 'x', true)",
  "select query_to_xml('select * from public.datasets', true, true, '')",
  "select * from ts_stat('select 1')",
  "select pg_sleep(10)",
  "select pg_read_file('/etc/passwd')",
  "select * from pg_stat_activity",
  "select * from pg_roles",
  "select * from public.datasets",
  "select * from ds_abc123abc123.data",
  "select * from orders o join ds_abc123abc123.customers c on true",
  "select * from orders join pg_roles on true",
  "select * from information_schema.tables",
  "select net.http_get('https://example.com')",
  "select extensions.uuid_generate_v4()",
  "select (select count(*) from pg_class)",
  "select 1; select 2",
  "with x as (delete from data returning *) select * from x",
  "select * into t from data",
  "select * from data for update",
  "insert into data values (1)",
  "copy data to stdout",
  "",
  "selec 1",
];

let bad = 0;
for (const sql of allow) {
  const r = await checkSql(sql);
  if ("error" in r) bad++;
  console.log("error" in r ? "BAD " : "ok  ", "allow ", JSON.stringify(sql), "error" in r ? `→ ${r.error}` : `→ ${JSON.stringify(r.sql)}`);
}
for (const sql of reject) {
  const r = await checkSql(sql);
  if (!("error" in r)) bad++;
  console.log("error" in r ? "ok  " : "BAD ", "reject", JSON.stringify(sql), "→", "error" in r ? r.error : "ALLOWED");
}
if (bad) process.exit(1);
