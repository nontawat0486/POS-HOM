// Local migration test: runs every migration + seed on PGlite and checks role permissions.
// Run from app/: npm run test:db
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = process.argv[2] ?? '..'
const db = new PGlite({ extensions: { pgcrypto } })
const sql = (f) => readFileSync(join(root, f), 'utf8')

// Minimal Supabase stand-in
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create schema extensions;
  create table auth.users (id uuid primary key, email text, raw_app_meta_data jsonb default '{}'::jsonb);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to authenticated, anon;
  grant usage on schema public to authenticated, anon, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
  create publication supabase_realtime;
`)
for (const f of readdirSync(join(root, 'supabase/migrations')).filter((n) => n.endsWith('.sql')).sort()) {
  await db.exec(sql('supabase/migrations/' + f))
  console.log('applied', f)
}

const U = { owner: '00000000-0000-0000-0000-000000000001', cashier: '00000000-0000-0000-0000-000000000002', server: '00000000-0000-0000-0000-000000000003', newbie: '00000000-0000-0000-0000-000000000004' }
await db.exec(`insert into auth.users values ('${U.owner}','owner@test'),('${U.cashier}','cashier@test'),('${U.server}','server@test'),('${U.newbie}','New@Test')`)

let pass = 0, fail = 0
async function as(who, q) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${who ? U[who] : ''}', false);` + (who ? 'set role authenticated;' : ''))
  try { return await db.query(q) } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`) }
}
async function ok(name, who, q) {
  try { await as(who, q); pass++; console.log('  ok  ', name) }
  catch (e) { fail++; console.log('  FAIL', name, '=>', e.message) }
}
async function denied(name, who, q) {
  try { const r = await as(who, q); if ((r.affectedRows ?? 0) === 0 && !/^\s*select/i.test(q)) { pass++; console.log('  ok  ', name, '(0 rows)') } else { fail++; console.log('  FAIL', name, '=> was allowed') } }
  catch (e) { pass++; console.log('  ok  ', name, '=>', e.message) }
}
// Refused with an error whose message matches `re` (a refusal for another reason is a failure)
async function refused(name, who, q, re) {
  try { await as(who, q); fail++; console.log('  FAIL', name, '=> was allowed') }
  catch (e) {
    if (re.test(e.message)) { pass++; console.log('  ok  ', name, '=>', e.message) }
    else { fail++; console.log('  FAIL', name, '=> wrong error:', e.message) }
  }
}

await ok('bootstrap_store', 'owner', `select bootstrap_store('ร้านทดสอบ', 'เจ้าของ')`)
const s = (await db.query(`select id from stores`)).rows[0].id
await db.exec(`insert into profiles (user_id, store_id, display_name, role) values ('${U.cashier}','${s}','แคชเชียร์','cashier'), ('${U.server}','${s}','เสิร์ฟ','server')`)
await db.exec(sql('supabase/seed.sql'))
console.log('seeded')

const one = async (q) => (await db.query(q)).rows[0]
const latte = (await one(`select id from menu_items where name='ลาเต้'`)).id
const bean = (await one(`select id from stock_items where name='เมล็ดกาแฟ'`)).id
const O1 = '10000000-0000-0000-0000-000000000001', L1 = '20000000-0000-0000-0000-000000000001', L2 = '20000000-0000-0000-0000-000000000002'

console.log('orders')
await ok('server opens bill', 'server', `insert into orders (id, store_id, bill_no, channel) values ('${O1}','${s}','A-261113-0001','dine_in')`)
await denied('server inserts discounted bill', 'server', `insert into orders (store_id, bill_no, channel, discount_total) values ('${s}','A-261113-0002','dine_in',10)`)
await denied('server sets discount', 'server', `update orders set discount_total = 20 where id='${O1}'`)
await denied('server marks paid', 'server', `update orders set status='paid' where id='${O1}'`)
await ok('cashier sets discount', 'cashier', `update orders set discount_total = 20 where id='${O1}'`)
await ok('server upserts bill keeping discount', 'server', `insert into orders (id, store_id, bill_no, channel, discount_total, total) values ('${O1}','${s}','A-261113-0001','dine_in',20,90) on conflict (id) do update set total = excluded.total, discount_total = excluded.discount_total`)
await denied('server deletes bill', 'server', `delete from orders where id='${O1}'`)

console.log('order_lines')
await ok('server adds line 1', 'server', `insert into order_lines (id, store_id, order_id, menu_item_id, qty, unit_price) values ('${L1}','${s}','${O1}','${latte}',1,55)`)
await ok('server adds line 2', 'server', `insert into order_lines (id, store_id, order_id, menu_item_id, qty, unit_price) values ('${L2}','${s}','${O1}','${latte}',1,55)`)
await ok('server drops unsent line 2', 'server', `update order_lines set status='voided' where id='${L2}'`)
await denied('un-void line 2', 'cashier', `update order_lines set status='new' where id='${L2}'`)
await ok('server sends line 1', 'server', `update order_lines set status='sent', sent_at=now() where id='${L1}'`)
await denied('server reverts line 1 to new', 'server', `update order_lines set status='new' where id='${L1}'`)
await denied('server voids sent line 1', 'server', `update order_lines set status='voided' where id='${L1}'`)
await ok('cashier voids sent line 1', 'cashier', `update order_lines set status='voided' where id='${L1}'`)

console.log('stock_movements')
await ok('server sale -18', 'server', `insert into stock_movements (store_id, stock_item_id, type, qty, ref_table, ref_id) values ('${s}','${bean}','sale',-18,'order_lines','${L1}')`)
await denied('server sale +18', 'server', `insert into stock_movements (store_id, stock_item_id, type, qty, ref_table, ref_id) values ('${s}','${bean}','sale',18,'order_lines','${L1}')`)
await denied('server sale_return without ref', 'server', `insert into stock_movements (store_id, stock_item_id, type, qty) values ('${s}','${bean}','sale_return',18)`)
await denied('server purchase', 'server', `insert into stock_movements (store_id, stock_item_id, type, qty) values ('${s}','${bean}','purchase',1000)`)
await ok('cashier purchase +1000', 'cashier', `insert into stock_movements (store_id, stock_item_id, type, qty) values ('${s}','${bean}','purchase',1000)`)
await denied('cashier waste +5', 'cashier', `insert into stock_movements (store_id, stock_item_id, type, qty) values ('${s}','${bean}','waste',5)`)
await denied('cashier updates movement', 'cashier', `update stock_movements set qty = -1 where stock_item_id='${bean}'`)
await denied('cashier deletes movement', 'cashier', `delete from stock_movements where stock_item_id='${bean}'`)
const lvl = await one(`select on_hand from stock_levels where stock_item_id='${bean}'`)
if (Number(lvl.on_hand) === 982) { pass++; console.log('  ok   stock_levels = 982') } else { fail++; console.log('  FAIL stock_levels =', lvl.on_hand) }

console.log('payments + paid lock')
await denied('server takes payment', 'server', `insert into payments (store_id, order_id, method, amount) values ('${s}','${O1}','cash',90)`)
await ok('cashier takes payment', 'cashier', `insert into payments (store_id, order_id, method, amount, tendered) values ('${s}','${O1}','cash',90,100)`)
await ok('cashier marks paid', 'cashier', `update orders set status='paid', closed_at=now() where id='${O1}'`)
await denied('cashier reopens paid bill', 'cashier', `update orders set status='open' where id='${O1}'`)
await denied('owner reopens paid bill', 'owner', `update orders set status='open' where id='${O1}'`)
await ok('re-push identical paid row', 'cashier', `update orders set status='paid' where id='${O1}'`)

console.log('master data + sync columns')
await denied('owner hard deletes category', 'owner', `delete from categories where name='เบเกอรี่'`)
await ok('owner soft deletes recipe', 'owner', `update recipes set deleted_at = now() where stock_item_id='${bean}'`)
await denied('server edits menu', 'server', `update menu_items set base_price = 1 where id='${latte}'`)
await ok('profiles.synced_at readable', 'server', `select user_id, synced_at from profiles`)
await denied('pin_hash hidden', 'server', `select pin_hash from profiles`)
await db.exec(`update menu_items set synced_at = '2000-01-01' where id='${latte}'`)
const sy = await one(`select synced_at > now() - interval '1 minute' as fresh from menu_items where id='${latte}'`)
if (sy.fresh) { pass++; console.log('  ok   synced_at is forced by server') } else { fail++; console.log('  FAIL synced_at can be set by client') }

async function eq(name, who, q, expected) {
  try {
    const got = Object.values((await as(who, q)).rows[0])[0]
    if (got === expected) { pass++; console.log('  ok  ', name, '=', got) } else { fail++; console.log('  FAIL', name, '=> got', got, 'expected', expected) }
  } catch (e) { fail++; console.log('  FAIL', name, '=>', e.message) }
}

console.log('PIN')
await eq('no PIN yet', 'server', `select has_my_pin()`, false)
await eq('verify before set', 'server', `select verify_my_pin('1234')`, 'unset')
await denied('PIN too short', 'server', `select set_my_pin('12')`)
await denied('PIN not digits', 'server', `select set_my_pin('12ab')`)
await ok('set PIN', 'server', `select set_my_pin('1234')`)
await eq('has PIN', 'server', `select has_my_pin()`, true)
await eq('verify ok', 'server', `select verify_my_pin('1234')`, 'ok')
await eq('verify wrong', 'server', `select verify_my_pin('0000')`, 'wrong')
await denied('change PIN without old', 'server', `select set_my_pin('5678')`)
await denied('change PIN with wrong old', 'server', `select set_my_pin('5678', '0000')`)
await ok('change PIN with old', 'server', `select set_my_pin('5678', '1234')`)
await eq('old PIN rejected', 'server', `select verify_my_pin('1234')`, 'wrong')
for (let i = 0; i < 4; i++) await as('server', `select verify_my_pin('0000')`)
await eq('locked after 5 wrong', 'server', `select verify_my_pin('5678')`, 'locked')
await eq('other user unaffected', 'cashier', `select verify_my_pin('1')`, 'unset')
await denied('cashier resets PIN', 'cashier', `select reset_staff_pin('${U.server}')`)
await ok('owner resets PIN', 'owner', `select reset_staff_pin('${U.server}')`)
await eq('PIN cleared', 'server', `select has_my_pin()`, false)
await denied('pin_fail_count hidden', 'server', `select pin_fail_count from profiles`)

console.log('staff')
await denied('cashier adds staff', 'cashier', `select add_staff('new@test', 'ใหม่', 'server')`)
await denied('add unknown email', 'owner', `select add_staff('nobody@test', 'ใหม่', 'server')`)
await denied('add as owner role', 'owner', `select add_staff('new@test', 'ใหม่', 'owner')`)
await ok('owner adds staff (email case-insensitive)', 'owner', `select add_staff(' new@test ', 'ใหม่', 'server')`)
await denied('add same user twice', 'owner', `select add_staff('new@test', 'ใหม่', 'server')`)
await eq('new staff sees own store', 'newbie', `select count(*)::int from stores`, 1)

console.log('0005 last write wins by tablet time + conflict log')
{
  const devA = (await one(`select id from devices where code='A'`)).id
  const devB = '30000000-0000-0000-0000-00000000000b'
  await db.exec(`insert into devices (id, store_id, code, name) values ('${devB}','${s}','B','เครื่อง B')`)
  const O2 = '10000000-0000-0000-0000-000000000002', O3 = '10000000-0000-0000-0000-000000000003'
  const O4 = '10000000-0000-0000-0000-000000000004', L4 = '20000000-0000-0000-0000-000000000004'
  const T = (m) => `'2026-01-01T10:${String(m).padStart(2, '0')}:00Z'`
  const q = (v) => (v === undefined || v === null ? 'null' : `'${v}'`)
  // The upsert the sync engine sends: the full row from the tablet
  const upOrder = (id, bill, f) => `insert into orders (id, store_id, bill_no, channel, status, discount_total, customer_name, closed_at,
      updated_at, base_updated_at, updated_device_id, changed_cols)
    values ('${id}','${s}','${bill}','dine_in','${f.status ?? 'open'}',${f.discount ?? 0},${q(f.name)},${f.status === 'paid' ? 'now()' : 'null'},
      ${f.at},${f.base ?? 'null'},'${f.dev}','{${(f.changed ?? []).join(',')}}')
    on conflict (id) do update set status = excluded.status, discount_total = excluded.discount_total,
      customer_name = excluded.customer_name, closed_at = excluded.closed_at, updated_at = excluded.updated_at,
      base_updated_at = excluded.base_updated_at, updated_device_id = excluded.updated_device_id, changed_cols = excluded.changed_cols`
  const upLine = (f) => `insert into order_lines (id, store_id, order_id, menu_item_id, qty, unit_price, note, status, sent_at,
      updated_at, base_updated_at, updated_device_id, changed_cols)
    values ('${f.id ?? L4}','${s}','${O2}','${latte}',${f.qty ?? 1},55,${q(f.note)},'${f.status ?? 'new'}',${f.status === 'sent' ? 'now()' : 'null'},
      ${f.at},${f.base ?? 'null'},'${f.dev}','{${(f.changed ?? []).join(',')}}')
    on conflict (id) do update set qty = excluded.qty, note = excluded.note, status = excluded.status, sent_at = excluded.sent_at,
      updated_at = excluded.updated_at, base_updated_at = excluded.base_updated_at,
      updated_device_id = excluded.updated_device_id, changed_cols = excluded.changed_cols`
  const conflicts = (where) => `select count(*)::int from sync_conflicts where ${where}`

  // Tablet clocks: A runs 10 minutes fast
  await ok('server reports clock of device A', 'server', `select report_device_clock('${devA}', now() + interval '10 minutes')`)
  await eq('skew of A is about +10 minutes', null, `select skew_ms between 590000 and 610000 from device_clocks where device_id='${devA}'`, true)
  await denied('report clock for an unknown device', 'server', `select report_device_clock(gen_random_uuid(), now())`)
  await denied('server reads device_clocks', 'server', `select * from device_clocks`)

  // Stale edit: B changed the discount at 10:05, A's offline name change from 10:01 arrives later
  await ok('server opens bill O2 on A', 'server', upOrder(O2, 'A-260101-0002', { at: T(0), dev: devA }))
  await ok('cashier sets discount on B (newer)', 'cashier', upOrder(O2, 'A-260101-0002', { discount: 10, at: T(5), base: T(0), dev: devB, changed: ['discount_total'] }))
  await ok('older edit from A is skipped, not refused', 'server', upOrder(O2, 'A-260101-0002', { name: 'ลุงชัย', at: T(1), base: T(0), dev: devA, changed: ['customer_name'] }))
  await eq('newer row kept', null, `select coalesce(customer_name, '-') || '/' || discount_total from orders where id='${O2}'`, '-/10.00')
  await eq('skipped edit is logged', null, conflicts(`row_id='${O2}' and column_name='customer_name' and loser_value = '"ลุงชัย"' and winner_value = 'null'`), 1)
  await eq('logged with the clock of the losing tablet', null, `select loser_clock_skew_ms between 590000 and 610000 from sync_conflicts where row_id='${O2}' and column_name='customer_name'`, true)
  await eq('only the changed column is logged', null, conflicts(`row_id='${O2}'`), 1)
  await ok('same stale edit resent', 'server', upOrder(O2, 'A-260101-0002', { name: 'ลุงชัย', at: T(1), base: T(0), dev: devA, changed: ['customer_name'] }))
  await eq('resend is one event', null, conflicts(`row_id='${O2}'`), 1)

  // Newer edit from a tablet that never saw B's discount (option A): the name is applied, the
  // discount it did not touch stays, and a server is not refused for a discount it never changed
  await ok('server on A renames without seeing the discount from B', 'server', upOrder(O2, 'A-260101-0002', { name: 'ป้าแดง', at: T(8), base: T(0), dev: devA, changed: ['customer_name'] }))
  await eq('newer name applied, discount kept', null, `select customer_name || '/' || discount_total from orders where id='${O2}'`, 'ป้าแดง/10.00')
  await eq('kept discount is not logged', null, conflicts(`row_id='${O2}'`), 1)
  // A newer edit still replaces a column the other tablet changed: that loss is logged
  await ok('owner on B changes the discount without seeing the rename', 'owner', upOrder(O2, 'A-260101-0002', { discount: 20, at: T(9), base: T(5), dev: devB, changed: ['discount_total'] }))
  await eq('newer discount applied, name replaced', null, `select coalesce(customer_name, '-') || '/' || discount_total from orders where id='${O2}'`, '-/20.00')
  await eq('overwritten name is logged', null, conflicts(`row_id='${O2}' and column_name='customer_name' and winner_value = 'null' and loser_value = '"ป้าแดง"' and loser_by = '${U.server}' and winner_by = '${U.owner}'`), 1)
  await eq('updated_by is set by the server', null, `select updated_by = '${U.owner}' from orders where id='${O2}'`, true)
  await ok('edit from the same tablet that saw the last version', 'owner', upOrder(O2, 'A-260101-0002', { name: 'ป้าแดง 2', discount: 20, at: T(10), base: T(9), dev: devB, changed: ['customer_name'] }))
  await eq('no conflict for a normal edit', null, conflicts(`row_id='${O2}'`), 2)
  await ok('edit with a time far in the future', 'owner', upOrder(O2, 'A-260101-0002', { name: 'อนาคต', discount: 20, at: `now() + interval '1 day'`, base: T(10), dev: devB, changed: ['customer_name'] }))
  await eq('future time is cut to at most now + 2 minutes', null, `select updated_at <= now() + interval '2 minutes 1 second' from orders where id='${O2}'`, true)

  // Order lines
  await ok('server adds line L4 on A', 'server', upLine({ at: T(0), dev: devA }))
  await ok('server adds a note on B (newer)', 'server', upLine({ note: 'ไม่หวาน', at: T(6), base: T(0), dev: devB, changed: ['note'] }))
  await ok('older qty change from A is skipped', 'server', upLine({ qty: 2, at: T(2), base: T(0), dev: devA, changed: ['qty'] }))
  await eq('line keeps qty 1 and the note', null, `select qty || '/' || note from order_lines where id='${L4}'`, '1/ไม่หวาน')
  await eq('line conflict logged under its bill', null, conflicts(`row_id='${L4}' and order_id='${O2}' and column_name='qty' and loser_value = '2'`), 1)
  // The app sends sent_at / closed_at in changed_cols together with the status
  await ok('older kitchen send from A arrives late', 'server', upLine({ status: 'sent', at: T(3), base: T(0), dev: devA, changed: ['status', 'sent_at'] }))
  await eq('kitchen send still applied, note kept', null, `select status || '/' || note || '/' || (sent_at is not null) from order_lines where id='${L4}'`, 'sent/ไม่หวาน/true')
  await eq('forward status move is not a conflict (nor its sent_at)', null, conflicts(`row_id='${L4}' and column_name in ('status', 'sent_at')`), 0)

  // Concurrent edits never move a line status back (the kitchen screen sets ready while a server edits)
  await ok('kitchen on B marks L4 ready', 'server', upLine({ status: 'ready', note: 'ไม่หวาน', at: T(7), base: T(6), dev: devB, changed: ['status'] }))
  // BILL_LIFECYCLE Q3: a line that left "new" only moves its status forward, so these are refused
  await refused('open: แก้รายการที่ส่งครัวแล้ว = ไม่ได้ (A still sees sent, edits the note)', 'server', upLine({ status: 'sent', note: 'หวานน้อย', at: T(8), base: T(6), dev: devA, changed: ['note'] }), /line_locked/)
  await eq('note and status ready kept', null, `select status || '/' || note from order_lines where id='${L4}'`, 'ready/ไม่หวาน')
  const L5 = '20000000-0000-0000-0000-000000000005'
  await ok('server adds line L5 on A', 'server', upLine({ id: L5, at: T(0), dev: devA }))
  await ok('B sends L5 to the kitchen', 'server', upLine({ id: L5, status: 'sent', at: T(2), base: T(0), dev: devB, changed: ['status', 'sent_at'] }))
  await refused('open: แก้รายการที่ส่งครัวแล้ว = ไม่ได้ (A still sees new, edits the note)', 'server', upLine({ id: L5, note: 'แยกน้ำแข็ง', at: T(3), base: T(0), dev: devA, changed: ['note'] }), /line_locked/)
  await eq('L5 stays sent with its sent_at, no note', null, `select status || '/' || coalesce(note, '-') || '/' || (sent_at is not null) from order_lines where id='${L5}'`, 'sent/-/true')
  await ok('kitchen on B marks L5 ready', 'server', upLine({ id: L5, status: 'ready', at: T(4), base: T(2), dev: devB, changed: ['status'] }))
  await refused('open: เปลี่ยนสถานะรายการ เดินหน้าอย่างเดียว (A sends L5 again without seeing ready: refused, so its stock cut is held)', 'server', upLine({ id: L5, status: 'sent', at: T(5), base: T(2), dev: devA, changed: ['status', 'sent_at'] }), /line_locked/)
  await eq('a lower status does not move L5 back', null, `select status from order_lines where id='${L5}'`, 'ready')
  await eq('only the qty loss is logged for L4/L5', null, conflicts(`row_id in ('${L4}','${L5}')`), 1)

  // A payment made offline is never lost to a newer edit, and the guards still apply
  await ok('cashier opens bill O3 on A', 'cashier', upOrder(O3, 'A-260101-0003', { at: T(0), dev: devA }))
  await ok('server names the bill on B (newer)', 'server', upOrder(O3, 'A-260101-0003', { name: 'โต๊ะริม', at: T(9), base: T(0), dev: devB, changed: ['customer_name'] }))
  await ok('older payment from A arrives late', 'cashier', upOrder(O3, 'A-260101-0003', { status: 'paid', at: T(3), base: T(0), dev: devA, changed: ['status', 'closed_at'] }))
  await eq('bill is paid and keeps the newer name', null, `select status || '/' || customer_name || '/' || (closed_at is not null) from orders where id='${O3}'`, 'paid/โต๊ะริม/true')
  await eq('late payment logs nothing (no false closed_at)', null, conflicts(`row_id='${O3}'`), 0)
  await ok('server opens bill O4 on A', 'server', upOrder(O4, 'A-260101-0004', { at: T(0), dev: devA }))
  await ok('server names O4 on B (newer)', 'server', upOrder(O4, 'A-260101-0004', { name: 'x', at: T(9), base: T(0), dev: devB, changed: ['customer_name'] }))
  await denied('older "paid" from a server is still refused by the guard', 'server', upOrder(O4, 'A-260101-0004', { status: 'paid', at: T(3), base: T(0), dev: devA, changed: ['status', 'closed_at'] }))
  await ok('cashier on B cancels O4', 'cashier', upOrder(O4, 'A-260101-0004', { status: 'cancelled', name: 'x', at: T(10), base: T(9), dev: devB, changed: ['status', 'closed_at'] }))
  await denied('paying a bill another tablet cancelled is still refused', 'cashier', upOrder(O4, 'A-260101-0004', { status: 'paid', name: 'x', at: T(11), base: T(9), dev: devA, changed: ['status', 'closed_at'] }))

  // A row cannot move to another store, so a skipped write cannot log into that store
  const S2 = '40000000-0000-0000-0000-000000000002'
  await db.exec(`insert into stores (id, name) values ('${S2}', 'ร้านอื่น')`)
  await denied('cashier moves a bill to another store with an old time', 'cashier', `update orders set store_id='${S2}', customer_name='SPAM2', updated_at=${T(0)}, changed_cols='{customer_name}' where id='${O2}'`)
  await eq('nothing logged in the other store', null, `select count(*)::int from sync_conflicts where store_id='${S2}'`, 0)
  await eq('bill stays in its store', null, `select store_id = '${s}' from orders where id='${O2}'`, true)

  // sync_conflicts permissions: owner reads and reviews, nobody inserts or deletes
  await eq('owner reads the log', 'owner', conflicts('true'), 3)
  await eq('cashier sees no log', 'cashier', conflicts('true'), 0)
  await eq('server sees no log', 'server', conflicts('true'), 0)
  await denied('cashier marks reviewed', 'cashier', `update sync_conflicts set status='reviewed'`)
  await ok('owner marks reviewed (sending someone else as reviewer)', 'owner', `update sync_conflicts set status='reviewed', reviewed_at=now(), reviewed_by='${U.cashier}' where row_id='${L4}'`)
  await eq('review time from the future is cut', 'owner', `select count(*)::int from sync_conflicts where reviewed_at > now()`, 0)
  await eq('reviewer recorded by the server', 'owner', `select reviewed_by = '${U.owner}' from sync_conflicts where row_id='${L4}'`, true)
  await ok('owner undoes the review', 'owner', `update sync_conflicts set status='open' where row_id='${L4}'`)
  await eq('undo clears the reviewer', 'owner', `select reviewed_by is null and reviewed_at is null from sync_conflicts where row_id='${L4}'`, true)
  await denied('owner edits a logged value', 'owner', `update sync_conflicts set loser_value = '5' where row_id='${L4}'`)
  await denied('owner deletes the log', 'owner', `delete from sync_conflicts`)
  await denied('owner inserts a log row', 'owner', `insert into sync_conflicts (store_id, table_name, row_id, order_id, column_name) values ('${s}','orders','${O2}','${O2}','x')`)
  await denied('cashier inserts a log row', 'cashier', `insert into sync_conflicts (store_id, table_name, row_id, order_id, column_name) values ('${s}','orders','${O2}','${O2}','x')`)
  await denied('client cannot call the trigger function directly', 'server', `select lww_client_time()`)
  await ok('audit_log takes detail', 'owner', `insert into audit_log (store_id, action, ref_table, ref_id, reason, actor_id, detail)
    values ('${s}','use_replaced_value','orders','${O2}','ใช้ค่าที่ถูกแทนที่จากการแก้ซ้อนกัน','${U.owner}','{"column":"discount_total","from":0,"to":10}')`)

  // total is no longer exempt from the conflict log (Reviewer r2 A)
  const O6 = '10000000-0000-0000-0000-000000000006'
  const upTotal = (total, f) => `insert into orders (id, store_id, bill_no, channel, total, updated_at, base_updated_at, updated_device_id, changed_cols)
    values ('${O6}','${s}','A-260101-0006','dine_in',${total},${f.at},${f.base ?? 'null'},'${f.dev}','{${(f.changed ?? []).join(',')}}')
    on conflict (id) do update set total = excluded.total, updated_at = excluded.updated_at,
      base_updated_at = excluded.base_updated_at, updated_device_id = excluded.updated_device_id, changed_cols = excluded.changed_cols`
  await ok('server opens bill O6 on A', 'server', upTotal(0, { at: T(0), dev: devA }))
  await ok('B adds items: total 50', 'server', upTotal(50, { at: T(5), base: T(0), dev: devB, changed: ['total'] }))
  await ok('A (never saw 50) adds items: total 30', 'server', upTotal(30, { at: T(6), base: T(0), dev: devA, changed: ['total'] }))
  await eq('replaced total is logged', null, conflicts(`row_id='${O6}' and column_name='total' and loser_value = '50.00'`), 1)

  console.log('0006 closed bills are locked')
  const O5 = '10000000-0000-0000-0000-000000000005', L6 = '20000000-0000-0000-0000-000000000006'
  const M1 = '50000000-0000-0000-0000-000000000001', P1 = '60000000-0000-0000-0000-000000000001', P2 = '60000000-0000-0000-0000-000000000002'
  const mod = (await one(`select id from modifiers limit 1`)).id
  const locked = /bill_locked/
  await ok('cashier opens bill O5 on A', 'cashier', upOrder(O5, 'A-260101-0005', { at: T(0), dev: devA }))
  await ok('line L6', 'server', `insert into order_lines (id, store_id, order_id, menu_item_id, qty, unit_price) values ('${L6}','${s}','${O5}','${latte}',1,100)`)
  await ok('option on L6 while it is new', 'server', `insert into order_line_modifiers (id, store_id, order_line_id, modifier_id, price_delta) values ('${M1}','${s}','${L6}','${mod}',0)`)
  await ok('L6 sent to the kitchen', 'server', `update order_lines set status='sent', sent_at=now() where id='${L6}'`)
  await refused('open: เพิ่มตัวเลือกให้รายการที่ส่งครัวแล้ว = ไม่ได้ (Q3)', 'server', `insert into order_line_modifiers (store_id, order_line_id, modifier_id) values ('${s}','${L6}','${mod}')`, /line_locked/)
  await refused('open: แก้ตัวเลือกของรายการที่ส่งครัวแล้ว = ไม่ได้ (Q3)', 'owner', `update order_line_modifiers set price_delta = 5 where id='${M1}'`, /line_locked/)
  await ok('cash 60', 'cashier', `insert into payments (id, store_id, order_id, method, amount, tendered) values ('${P1}','${s}','${O5}','cash',60,100)`)
  await ok('PromptPay 40', 'cashier', `insert into payments (id, store_id, order_id, method, amount) values ('${P2}','${s}','${O5}','promptpay',40)`)
  await ok('cashier on B pays O5 (total 100, VAT 7)', 'cashier', `update orders set status='paid', closed_at=now(), total=100, vat_amount=7,
    updated_at=${T(5)}, base_updated_at=${T(0)}, updated_device_id='${devB}', changed_cols='{status,closed_at,total,vat_amount}' where id='${O5}'`)
  // Reviewer r2 probe3: these used to overwrite total / delete the paid bill with nothing logged
  await refused('server on A (still sees it open) renames: refused', 'server', upOrder(O5, 'A-260101-0005', { name: 'ลุงชัย', at: T(8), base: T(0), dev: devA, changed: ['customer_name'] }), locked)
  await refused('older edit from A: refused, not skipped', 'server', upOrder(O5, 'A-260101-0005', { name: 'ลุงชัย', at: T(1), base: T(0), dev: devA, changed: ['customer_name'] }), locked)
  await refused('server deletes the paid bill', 'server', `update orders set deleted_at = now() where id='${O5}'`, locked)
  await refused('owner changes the total of the paid bill', 'owner', `update orders set total = 0 where id='${O5}'`, locked)
  await refused('owner renames the paid bill (no exception for names)', 'owner', `update orders set customer_name = 'x' where id='${O5}'`, locked)
  await eq('paid bill unchanged', null, `select status || '/' || total || '/' || vat_amount || '/' || (deleted_at is null) || '/' || coalesce(customer_name, '-') from orders where id='${O5}'`, 'paid/100.00/7.00/true/-')
  await eq('a refused edit is not logged as a conflict', null, conflicts(`row_id='${O5}'`), 0)
  await ok('resending the stored paid row is accepted', 'cashier', `update orders set status='paid' where id='${O5}'`)
  await refused('add a line to the paid bill', 'server', `insert into order_lines (store_id, order_id, menu_item_id, qty, unit_price) values ('${s}','${O5}','${latte}',1,55)`, locked)
  await refused('change qty on the paid bill', 'cashier', `update order_lines set qty = 2 where id='${L6}'`, locked)
  await refused('void a line of the paid bill', 'owner', `update order_lines set status='voided' where id='${L6}'`, locked)
  // ก6: no kitchen exception any more
  await refused('paid: เปลี่ยนสถานะรายการ = ไม่ได้ (kitchen marks ready)', 'server', `update order_lines set status='ready' where id='${L6}'`, locked)
  await refused('paid: รับเงิน = ไม่ได้ (r3-1: a second cash payment)', 'cashier', `insert into payments (store_id, order_id, method, amount) values ('${s}','${O5}','cash',100)`, locked)
  await refused('cancelled: รับเงิน = ไม่ได้ (r3-1)', 'cashier', `insert into payments (store_id, order_id, method, amount) values ('${s}','${O4}','cash',50)`, locked)
  await eq('paid bill still took 100 only', null, `select sum(amount)::text from payments where order_id='${O5}'`, '100.00')
  await refused('add an option on the paid bill', 'server', `insert into order_line_modifiers (store_id, order_line_id, modifier_id) values ('${s}','${L6}','${mod}')`, locked)
  await refused('change an option price on the paid bill', 'owner', `update order_line_modifiers set price_delta = 5 where id='${M1}'`, locked)
  await refused('rename a cancelled bill', 'cashier', `update orders set customer_name = 'y' where id='${O4}'`, locked)

  console.log('0007 void_bill command (BILL_LIFECYCLE 5.1-5.4)')
  const R1 = '60000000-0000-0000-0000-000000000011'
  const C1 = '80000000-0000-0000-0000-000000000001', C2 = '80000000-0000-0000-0000-000000000002', C3 = '80000000-0000-0000-0000-000000000003'
  const lit = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`
  const voidCmd = (who, f = {}) => ({
    id: f.id ?? C1, type: 'void_bill', store_id: f.store ?? s, device_id: devB, actor_id: f.actor ?? U[who],
    created_at: '2026-01-01T10:12:00Z', order_id: f.order ?? O5, reason: f.reason ?? 'ลูกค้าขอยกเลิก',
    promptpay_refund_method: f.pp ?? 'promptpay', refunds: f.refunds ?? [{ payment_id: P1, refund_id: R1 }],
  })
  const run = (who, f) => `select run_command(${lit(voidCmd(who, f))})`
  const voidRows = (id) => `select (select count(*) from audit_log where ref_id='${id}' and action='void_bill') || '/'
    || (select count(*) from payments where order_id='${id}' and kind='refund') || '/' || (select count(*) from voided_bills where order_id='${id}')
    || '/' || (select status from orders where id='${id}')`

  // Tablets cannot do any step of a void themselves
  await ok('cashier writes a void_bill audit row', 'cashier', `insert into audit_log (store_id, action, ref_table, ref_id, amount, reason, actor_id) values ('${s}','void_bill','orders','${O5}',100,'ลูกค้าขอยกเลิก','${U.cashier}')`)
  await refused('paid: Void บิลทางแถว = ไม่ได้ (paid -> voided needs the command)', 'cashier', `update orders set status='voided' where id='${O5}'`, locked)
  await refused('Void ทางแถวแม้ตั้ง pos.command เอง = ไม่ได้', 'cashier', `update orders set status='voided' where id='${O5}' and set_config('pos.command', 'void_bill', true) is not null`, locked)
  await refused('คืนเงินทางแถว = ไม่ได้', 'cashier', `insert into payments (store_id, order_id, method, amount, kind, refund_of) values ('${s}','${O5}','cash',-60,'refund','${P1}')`, /refund_needs_void/)
  await denied('สำเนาบิล Void ทางแถว = ไม่ได้', 'owner', `insert into voided_bills (store_id, order_id, bill_no, reason) values ('${s}','${O5}','x','x')`)
  await denied('client calls cmd_void_bill directly', 'cashier', `select cmd_void_bill(${lit(voidCmd('cashier'))})`)
  await denied('client inserts a command row', 'owner', `insert into commands (id, store_id, type, actor_id, payload, result, created_at) values ('${C3}','${s}','void_bill','${U.owner}','{}','{}',now())`)

  // Refused commands store nothing (5.4)
  await refused('server: Void บิล = ไม่ได้ (42501)', 'server', run('server'), /only owner\/cashier/)
  await refused('command sent for another user', 'cashier', run('cashier', { actor: U.owner }), /runs as the user/)
  await refused('command for another store', 'cashier', run('cashier', { store: S2 }), /store of its user/)
  await refused('Void ต้องมีเหตุผล (spaces only)', 'cashier', run('cashier', { reason: '   ' }), /void_needs_reason/)
  await refused('open: Void บิล = ไม่ได้ (void_needs_paid)', 'cashier', run('cashier', { order: O6 }), /void_needs_paid/)
  await refused('cancelled: Void บิล = ไม่ได้ (void_needs_paid)', 'cashier', run('cashier', { order: O4 }), /void_needs_paid/)
  await refused('Void a bill that is not on the server', 'cashier', run('cashier', { order: '10000000-0000-0000-0000-0000000000ff' }), /bill_not_found/)
  await refused('a step fails half-way (refund id already used): whole command undone', 'cashier', run('cashier', { refunds: [{ payment_id: P1, refund_id: P2 }] }), /duplicate key|unique/)
  await eq('refused commands left nothing (audit / refunds / copy / status)', null, voidRows(O5), '1/0/0/paid')
  await eq('no command stored', null, `select count(*)::int from commands`, 0)

  // Reviewer r3-2 (probe4 D): the tablet saw only the cash payment, PromptPay 40 came from another tablet
  await ok('paid: Void บิล = ได้ (C) (tablet saw 1 of 2 payments)', 'cashier', run('cashier'))
  await eq('one step: audit 1 (with the probe row: 2) / 2 refunds / 1 copy / voided', null, voidRows(O5), '2/2/1/voided')
  await eq('net of the voided bill is 0', null, `select sum(amount)::text from payments where order_id='${O5}'`, '0.00')
  await eq('refund of the seen payment keeps the tablet id', null, `select method || '/' || amount from payments where id='${R1}' and refund_of='${P1}'`, 'cash/-60.00')
  await eq('refund of the unseen payment made by the server (Q11, UUIDv7, PromptPay ก5)', null, `select method || '/' || amount || '/' || substr(id::text, 15, 1) from payments where refund_of='${P2}'`, 'promptpay/-40.00/7')
  await eq('cash refund comes off the cash total (ก3)', null, `select sum(amount)::text from payments where order_id='${O5}' and method='cash'`, '0.00')
  await eq('refund time is the tablet time of the command', null, `select count(*)::int from payments where order_id='${O5}' and kind='refund' and created_at = '2026-01-01T10:12:00Z'`, 2)
  await eq('r3-3: only the status changed (name, total, closed_at kept)', null, `select status || '/' || total || '/' || coalesce(customer_name, '-') || '/' || (closed_at is not null) || '/' || (updated_by = '${U.cashier}') from orders where id='${O5}'`, 'voided/100.00/-/true/true')
  await eq('audit row of the command', null, `select amount || '/' || reason || '/' || (actor_id = '${U.cashier}') || '/' || (detail->>'command_id') from audit_log where ref_id='${O5}' and action='void_bill' and detail is not null`, `100.00/ลูกค้าขอยกเลิก/true/${C1}`)
  await eq('copy built by the server (ก2)', null, `select bill_no || '/' || paid_total || '/' || refund_total || '/' || jsonb_array_length(snapshot->'lines') || '/'
    || jsonb_array_length(snapshot->'modifiers') || '/' || jsonb_array_length(snapshot->'payments') || '/' || (snapshot->'order'->>'status') || '/'
    || reason || '/' || (voided_by = '${U.cashier}') || '/' || (device_id = '${devB}') from voided_bills where order_id='${O5}'`,
    'A-260101-0005/100.00/-100.00/1/1/4/voided/ลูกค้าขอยกเลิก/true/true')
  await eq('stock is not returned by a void (ก4)', null, `select count(*)::int from stock_movements where ref_id='${L6}'`, 0)
  await eq('command stored with its result', null, `select type || '/' || (actor_id = '${U.cashier}') || '/' || (result->>'status') || '/' || jsonb_array_length(result->'refund_ids') from commands where id='${C1}'`, 'void_bill/true/voided/2')

  // Idempotent (5.1)
  await eq('resend of the same command returns the stored result', 'cashier', `select run_command(${lit(voidCmd('cashier'))}) = (select result from commands where id='${C1}')`, true)
  await eq('resend did nothing', null, voidRows(O5), '2/2/1/voided')
  await refused('same id, other payload = command_id_reused', 'cashier', run('cashier', { reason: 'อื่น' }), /command_id_reused/)
  await refused('same id, other user = command_id_reused', 'owner', run('owner'), /command_id_reused/)
  // Q7: another tablet voids the same bill with its own command
  await eq('voided: Void บิลซ้ำ (Q7) = สำเร็จแบบไม่ทำอะไร', 'owner', `select (run_command(${lit(voidCmd('owner', { id: C2, reason: 'ซ้ำจากเครื่อง A' }))})->>'duplicate')`, 'true')
  await eq('Q7: no second refund or copy', null, voidRows(O5), '2/2/1/voided')
  await eq('Q7: second reason kept as void_bill_duplicate', null, `select reason from audit_log where ref_id='${O5}' and action='void_bill_duplicate'`, 'ซ้ำจากเครื่อง A')

  // The voided bill and its copy
  await refused('voided: แก้ช่องบิล = ไม่ได้', 'owner', `update orders set customer_name = 'z' where id='${O5}'`, locked)
  await refused('voided cannot go back to paid', 'owner', `update orders set status='paid' where id='${O5}'`, locked)
  await refused('voided: รับเงิน = ไม่ได้', 'cashier', `insert into payments (store_id, order_id, method, amount) values ('${s}','${O5}','cash',10)`, locked)
  await denied('refund the same payment twice', 'owner', `insert into payments (store_id, order_id, method, amount, kind, refund_of) values ('${s}','${O5}','cash',-60,'refund','${P1}')`)
  await denied('cashier edits a payment', 'cashier', `update payments set amount = 1 where id='${P1}'`)
  await denied('cashier edits the void copy', 'cashier', `update voided_bills set reason = 'x' where order_id='${O5}'`)
  await denied('owner deletes the void copy', 'owner', `delete from voided_bills where order_id='${O5}'`)
  await eq('owner reads the void copy', 'owner', `select count(*)::int from voided_bills`, 1)
  await eq('server cannot read void copies', 'server', `select count(*)::int from voided_bills`, 0)
  await eq('cashier reads commands', 'cashier', `select count(*)::int from commands`, 2)
  await eq('server cannot read commands', 'server', `select count(*)::int from commands`, 0)
  await denied('owner edits a command', 'owner', `update commands set result = '{}'`)
  await denied('owner deletes a command', 'owner', `delete from commands`)
  await ok('voided: ส่งแถวเดิมซ้ำ = รับ ไม่ทำอะไร', 'cashier', `update orders set status='voided' where id='${O5}'`)
}

// docs/BILL_LIFECYCLE.md: one test (at least) per cell of table 2 (action x bill status) and table 4
// (line status). Test names start with the cell: "<status>: <action> = ได้/ไม่ได้".
console.log('BILL_LIFECYCLE table 2: action x bill status')
{
  const id = (n) => `90000000-0000-0000-0000-${String(n).padStart(12, '0')}`
  const mod = (await one(`select id from modifiers limit 1`)).id
  const L = /bill_locked/
  const bill = (o, no) => `insert into orders (id, store_id, bill_no, channel) values ('${o}','${s}','B-${no}','dine_in')`
  const line = (l, o, st = 'new') => `insert into order_lines (id, store_id, order_id, menu_item_id, qty, unit_price, status, sent_at)
    values ('${l}','${s}','${o}','${latte}',1,50,'${st}',${st === 'new' ? 'null' : 'now()'})`
  const option = (m, l) => `insert into order_line_modifiers (id, store_id, order_line_id, modifier_id) values ('${m}','${s}','${l}','${mod}')`
  const pay = (p, o, method = 'cash', amount = 50) => `insert into payments (id, store_id, order_id, method, amount) values ('${p}','${s}','${o}','${method}',${amount})`
  const close = (o, st) => `update orders set status='${st}', closed_at=now() + interval '1 second' where id='${o}'`
  const lit = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`
  let cmdN = 0
  const voidOf = (who, o, f = {}) => `select run_command(${lit({
    id: `81000000-0000-0000-0000-${String(++cmdN).padStart(12, '0')}`, type: 'void_bill', store_id: s, device_id: null,
    actor_id: U[who], created_at: new Date().toISOString(), order_id: o, reason: 'ทดสอบ', promptpay_refund_method: f.pp ?? 'promptpay', refunds: f.refunds ?? [] })})`

  const BO = id(1), BP = id(2), BC = id(3), BV = id(4), BX = id(5), BY = id(6), BW = id(7), BP2 = id(8)
  const LN = id(11), LS = id(12), LP = id(13), LC = id(14), LV = id(15), LS2 = id(17)
  const MN = id(21), MP = id(22)
  for (const q of [
    bill(BO, 1), line(LN, BO), option(MN, LN), line(LS, BO, 'sent'), line(LS2, BO, 'sent'),
    bill(BP, 2), line(LP, BP), option(MP, LP), line(id(61), BP, 'sent'), line(id(62), BP, 'preparing'), line(id(63), BP, 'ready'),
    line(id(64), BP, 'served'), line(id(65), BP, 'voided'), pay(id(31), BP), close(BP, 'paid'),
    bill(BC, 3), line(LC, BC), close(BC, 'cancelled'),
    bill(BV, 4), line(LV, BV, 'sent'), pay(id(32), BV, 'promptpay', 30), close(BV, 'paid'),
    bill(BX, 5), bill(BY, 6), bill(BW, 7), pay(id(34), BW),
    bill(BP2, 8), pay(id(35), BP2, 'promptpay', 40), close(BP2, 'paid'),
  ]) await as('cashier', q)
  await ok('setup: voided bill (owner, PromptPay refunded as cash)', 'owner', voidOf('owner', BV, { pp: 'cash' }))
  await eq('ก5: PromptPay refunded as cash when chosen', null, `select method::text from payments where order_id='${BV}' and kind='refund'`, 'cash')
  const closed = { paid: BP, cancelled: BC, voided: BV }
  const closedLine = { paid: LP, cancelled: LC, voided: LV }

  // แก้ช่องบิล
  await ok('open: แก้ช่องบิล = ได้ (S)', 'server', `update orders set customer_name='โต๊ะริม', channel='takeaway' where id='${BO}'`)
  for (const [st, o] of Object.entries(closed)) await refused(`${st}: แก้ช่องบิล = ไม่ได้`, 'owner', `update orders set customer_name='x' where id='${o}'`, L)
  // เพิ่มรายการ / เพิ่มตัวเลือก
  await ok('open: เพิ่มรายการ = ได้ (S)', 'server', line(id(41), BO))
  await ok('open: เพิ่มตัวเลือก (รายการ new) = ได้ (S)', 'server', option(id(42), LN))
  for (const [st, o] of Object.entries(closed)) {
    await refused(`${st}: เพิ่มรายการ = ไม่ได้`, 'owner', line(id(100 + Object.keys(closed).indexOf(st)), o), L)
    await refused(`${st}: เพิ่มตัวเลือก = ไม่ได้`, 'owner', option(id(110 + Object.keys(closed).indexOf(st)), closedLine[st]), L)
  }
  // แก้รายการ
  await ok('open: แก้รายการ new = ได้ (S)', 'server', `update order_lines set qty=2, note='หวานน้อย' where id='${LN}'`)
  await refused('open: แก้รายการที่ส่งครัวแล้ว = ไม่ได้ (Q3)', 'owner', `update order_lines set qty=2 where id='${LS}'`, /line_locked/)
  await refused('open: แก้ตัวเลือกของรายการที่ส่งครัวแล้ว = ไม่ได้ (Q3)', 'server', option(id(43), LS), /line_locked/)
  for (const [st, l] of Object.entries(closedLine)) await refused(`${st}: แก้รายการ = ไม่ได้`, 'owner', `update order_lines set qty=3 where id='${l}'`, L)
  await refused('paid: แก้ตัวเลือก = ไม่ได้', 'owner', `update order_line_modifiers set price_delta=5 where id='${MP}'`, L)
  // void รายการ
  await ok('open: void รายการ new = ได้ (S ไม่ต้องมีเหตุผล)', 'server', `update order_lines set status='voided' where id='${id(41)}'`)
  await denied('open: void รายการที่ส่งครัวแล้ว (S) = ไม่ได้', 'server', `update order_lines set status='voided' where id='${LS2}'`)
  await ok('open: void รายการที่ส่งครัวแล้ว (C) = ได้', 'cashier', `update order_lines set status='voided' where id='${LS2}'`)
  for (const [st, l] of Object.entries(closedLine)) await refused(`${st}: void รายการ = ไม่ได้`, 'owner', `update order_lines set status='voided' where id='${l}'`, L)
  // ส่วนลด
  await denied('open: ส่วนลด (S) = ไม่ได้', 'server', `update orders set discount_total=5 where id='${BO}'`)
  await ok('open: ส่วนลด (C) = ได้', 'cashier', `update orders set discount_total=5 where id='${BO}'`)
  for (const [st, o] of Object.entries(closed)) await refused(`${st}: ส่วนลด = ไม่ได้`, 'owner', `update orders set discount_total=1 where id='${o}'`, L)
  // รับเงิน
  await denied('open: รับเงิน (S) = ไม่ได้', 'server', pay(id(36), BX))
  await ok('open: รับเงิน (C) = ได้', 'cashier', pay(id(37), BX))
  for (const [st, o] of Object.entries(closed)) await refused(`${st}: รับเงิน = ไม่ได้`, 'cashier', pay(id(120 + Object.keys(closed).indexOf(st)), o), L)
  // ปิดบิล (row path until pay_bill in step 4)
  await denied('open: ปิดบิล (S) = ไม่ได้', 'server', close(BX, 'paid'))
  await ok('open: ปิดบิล (C) = ได้', 'cashier', close(BX, 'paid'))
  for (const [st, o] of Object.entries(closed)) await refused(`${st}: ปิดบิล = ไม่ได้`, 'owner', close(o, 'paid'), L)
  // ยกเลิกบิล
  await denied('open: ยกเลิกบิล (S) = ไม่ได้', 'server', close(BY, 'cancelled'))
  await refused('open: ยกเลิกบิลที่รับเงินแล้ว = ไม่ได้ (Q1)', 'cashier', close(BW, 'cancelled'), /cancel_has_payment/)
  await ok('open: ยกเลิกบิล (C, ยังไม่รับเงิน) = ได้', 'cashier', close(BY, 'cancelled'))
  for (const [st, o] of Object.entries(closed)) await refused(`${st}: ยกเลิกบิล = ไม่ได้`, 'owner', close(o, 'cancelled'), L)
  // Void บิล
  await refused('open: Void บิล = ไม่ได้', 'owner', voidOf('owner', BO), /void_needs_paid/)
  await ok('paid: Void บิล (O) = ได้', 'owner', voidOf('owner', BP2))
  await eq('paid: Void บิล (O): voided, net 0', null, `select (select status::text from orders where id='${BP2}') || '/' || (select sum(amount) from payments where order_id='${BP2}')`, 'voided/0.00')
  await refused('cancelled: Void บิล = ไม่ได้', 'owner', voidOf('owner', BC), /void_needs_paid/)
  await eq('voided: Void บิลซ้ำ = สำเร็จไม่ทำอะไร (Q7)', 'cashier', `select (${voidOf('cashier', BV)})->>'duplicate'`, 'true')
  // Q7: tablet B voids the same bill with its own refund id. The result tells B the server made
  // none of its refunds (refund_ids []), so B drops its own row (outbox settleCommand)
  const RB = id(140)
  await eq('Q7: เครื่องที่สอง Void ซ้ำ ผลมี refund_ids ว่าง', 'cashier',
    `select ((${voidOf('cashier', BV, { refunds: [{ payment_id: id(32), refund_id: RB }] })})->'refund_ids')::text`, '[]')
  await eq('Q7: เซิร์ฟเวอร์ไม่มีแถวคืนเงินของเครื่องที่สอง, คืนเงิน 1 แถว, ยอดสุทธิ 0', null,
    `select (select count(*) from payments where id='${RB}') || '/' || (select count(*) from payments where order_id='${BV}' and kind='refund')
      || '/' || (select sum(amount) from payments where order_id='${BV}')`, '0/1/0.00')
  // ลบ
  await refused('open: ลบบิล = ไม่ได้ (Q2)', 'owner', `update orders set deleted_at=now() where id='${BO}'`, /bill_no_delete/)
  await refused('open: สร้างบิลที่ลบแล้ว = ไม่ได้ (Q2)', 'owner', `insert into orders (store_id, bill_no, channel, deleted_at) values ('${s}','B-99','dine_in',now())`, /bill_no_delete/)
  // ตาราง 1 (ใหม่) -> open: every role, the closing steps come after (ก9)
  let newNo = 200
  for (const who of ['server', 'cashier', 'owner']) {
    for (const st of ['paid', 'cancelled', 'voided']) {
      await refused(`(ใหม่) สร้างบิลเป็น ${st} (${who}) = ไม่ได้`, who,
        `insert into orders (store_id, bill_no, channel, status, closed_at) values ('${s}','B-${++newNo}','dine_in','${st}',now())`,
        st === 'voided' ? /void_needs_paid/ : /bill_must_start_open/)
    }
  }
  await refused('open: ลบรายการ = ไม่ได้ (Q2, void it)', 'server', `update order_lines set deleted_at=now() where id='${LN}'`, /line_no_delete/)
  for (const [st, o] of Object.entries(closed)) await refused(`${st}: ลบ = ไม่ได้`, 'owner', `update orders set deleted_at=now() where id='${o}'`, L)
  // เปลี่ยนสถานะรายการ
  await ok('open: เปลี่ยนสถานะรายการ new -> sent (S) = ได้', 'server', `update order_lines set status='sent', sent_at=now() where id='${LN}'`)
  await ok('open: เปลี่ยนสถานะรายการ sent -> preparing (S) = ได้', 'server', `update order_lines set status='preparing' where id='${LS}'`)
  await refused('open: เปลี่ยนสถานะรายการถอยหลัง = ไม่ได้', 'server', `update order_lines set status='sent' where id='${LS}'`, /line_locked/)
  for (const [st, l] of Object.entries(closedLine)) await refused(`${st}: เปลี่ยนสถานะรายการ = ไม่ได้ (ก6)`, 'server', `update order_lines set status='served' where id='${l}'`, L)
  // ส่งแถวเดิมซ้ำ
  for (const [st, o] of Object.entries({ open: BO, ...closed })) {
    await ok(`${st}: ส่งแถวเดิมซ้ำ = รับ`, 'cashier', `update orders set customer_name = customer_name, status = status where id='${o}'`)
  }

  console.log('BILL_LIFECYCLE table 4: line status')
  const B4 = id(9)
  const ln = (n, st) => line(id(n), B4, st)
  for (const q of [bill(B4, 9), ln(51, 'new'), ln(57, 'new'), ln(52, 'sent'), ln(58, 'sent'), ln(53, 'preparing'), ln(59, 'preparing'),
    ln(54, 'ready'), ln(66, 'ready'), ln(55, 'served'), ln(56, 'voided')]) await as('cashier', q)
  const onHand = async () => (await one(`select on_hand from stock_levels where stock_item_id='${bean}'`)).on_hand
  const before = await onHand()
  await ok('new: ไปต่อ sent (S) = ได้', 'server', `update order_lines set status='sent', sent_at=now() where id='${id(57)}'`)
  await ok('new: ไปต่อ voided (S ไม่ต้องมีเหตุผล) = ได้', 'server', `update order_lines set status='voided' where id='${id(51)}'`)
  await eq('new: สต็อก ยังไม่ตัด (DB never cuts by itself)', null, `select on_hand::text from stock_levels where stock_item_id='${bean}'`, String(before))
  await refused('new: ในบิลปิด แก้ไม่ได้', 'server', `update order_lines set note='x' where id='${LP}'`, L)
  await ok('sent: ไปต่อ served (S) = ได้', 'server', `update order_lines set status='served' where id='${id(52)}'`)
  await denied('sent: ไปต่อ voided (S) = ไม่ได้', 'server', `update order_lines set status='voided' where id='${id(58)}'`)
  await ok('sent: ไปต่อ voided (C) = ได้', 'cashier', `update order_lines set status='voided' where id='${id(58)}'`)
  await ok('sent: สต็อก ตัดตอนส่งครัว (sale, S) = ได้', 'server', `insert into stock_movements (store_id, stock_item_id, type, qty, ref_table, ref_id) values ('${s}','${bean}','sale',-18,'order_lines','${id(58)}')`)
  await ok('sent: void ก่อนทำ คืนเป็น sale_return (C) = ได้', 'cashier', `insert into stock_movements (store_id, stock_item_id, type, qty, ref_table, ref_id) values ('${s}','${bean}','sale_return',18,'order_lines','${id(58)}')`)
  await refused('sent: ในบิลปิด แก้ไม่ได้', 'server', `update order_lines set status='preparing' where id='${id(61)}'`, L)
  await ok('preparing: ไปต่อ ready (S) = ได้', 'server', `update order_lines set status='ready' where id='${id(53)}'`)
  await denied('preparing: ไปต่อ voided (S) = ไม่ได้', 'server', `update order_lines set status='voided' where id='${id(59)}'`)
  await ok('preparing: ไปต่อ voided (C) = ได้', 'cashier', `update order_lines set status='voided' where id='${id(59)}'`)
  await ok('preparing: void หลังทำ ไม่คืน ลง audit_log เป็นของเสีย (C) = ได้', 'cashier', `insert into audit_log (store_id, action, ref_table, ref_id, reason, actor_id, detail) values ('${s}','void_line','order_lines','${id(59)}','ลูกค้าเปลี่ยนใจ','${U.cashier}','{"waste":true}')`)
  await refused('preparing: ในบิลปิด แก้ไม่ได้', 'server', `update order_lines set status='ready' where id='${id(62)}'`, L)
  await ok('ready: ไปต่อ served (S) = ได้', 'server', `update order_lines set status='served' where id='${id(54)}'`)
  await denied('ready: ไปต่อ voided (S) = ไม่ได้', 'server', `update order_lines set status='voided' where id='${id(66)}'`)
  await ok('ready: ไปต่อ voided (C) = ได้', 'cashier', `update order_lines set status='voided' where id='${id(66)}'`)
  await ok('ready: void ไม่คืน ลง audit_log เป็นของเสีย (C) = ได้', 'cashier', `insert into audit_log (store_id, action, ref_table, ref_id, reason, actor_id, detail) values ('${s}','void_line','order_lines','${id(66)}','ทำหก','${U.cashier}','{"waste":true}')`)
  await refused('ready: ในบิลปิด แก้ไม่ได้', 'server', `update order_lines set status='served' where id='${id(63)}'`, L)
  await denied('served: ไปต่อ voided (S) = ไม่ได้', 'server', `update order_lines set status='voided' where id='${id(55)}'`)
  await ok('served: ไปต่อ voided (C) = ได้', 'cashier', `update order_lines set status='voided' where id='${id(55)}'`)
  await ok('served: void ไม่คืน ลง audit_log เป็นของเสีย (C) = ได้', 'cashier', `insert into audit_log (store_id, action, ref_table, ref_id, reason, actor_id, detail) values ('${s}','void_line','order_lines','${id(55)}','ลูกค้าไม่พอใจ','${U.cashier}','{"waste":true}')`)
  await refused('served: ในบิลปิด แก้ไม่ได้', 'owner', `update order_lines set status='voided' where id='${id(64)}'`, L)
  await refused('voided: ไปต่อ = ไม่มี', 'owner', `update order_lines set status='served' where id='${id(56)}'`, /line_locked/)
  await refused('voided: ในบิลปิด ค้างตามเดิม แก้ไม่ได้', 'owner', `update order_lines set note='x' where id='${id(65)}'`, L)
  await eq('ก4: Void บิลไม่คืนสต็อก (no movement for lines of voided bills)', null, `select count(*)::int from stock_movements where ref_id in ('${LV}')`, 0)
}

console.log('0008 step 4 order commands (pay_bill, cancel_bill, void_line, set_discount)')
{
  const id = (n) => `98000000-0000-0000-0000-${String(n).padStart(12, '0')}`
  const devA = (await one(`select id from devices where code='A'`)).id
  const lit = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`
  let cmdSeq = 0
  const cmd = (who, type, body) => `select run_command(${lit({
    id: `88000000-0000-0000-0000-${String(++cmdSeq).padStart(12, '0')}`,
    type, store_id: s, device_id: devA, actor_id: U[who], created_at: '2026-12-02T10:00:00Z', ...body,
  })})`
  const bill = (o, no) => `insert into orders (id, store_id, bill_no, channel, total) values ('${o}','${s}','S4-${no}','dine_in',0)`
  const line = (l, o, price, qty = 1, st = 'new') => `insert into order_lines (id, store_id, order_id, menu_item_id, qty, unit_price, status, sent_at)
    values ('${l}','${s}','${o}','${latte}',${qty},${price},'${st}',${st === 'new' ? 'null' : 'now()'})`

  const B1 = id(1), B2 = id(2), B3 = id(3), B4 = id(4), B5 = id(5)
  const L1 = id(11), L2 = id(12), L3 = id(13), L4 = id(14), L5 = id(15), L6 = id(16), L7 = id(17), L8 = id(18), L9 = id(19)
  const P1 = id(31), P2 = id(32), P3 = id(33), P4 = id(34)
  for (const q of [
    bill(B1, 1), line(L1, B1, 55, 2, 'sent'), line(L2, B1, 65, 1, 'preparing'), line(L3, B1, 30, 1, 'new'),
    bill(B2, 2), line(L4, B2, 60, 1, 'sent'), line(L5, B2, 80, 1, 'preparing'), line(L6, B2, 40, 1, 'new'),
    bill(B3, 3),
    bill(B4, 4), line(L7, B4, 50, 1, 'ready'), line(L8, B4, 70, 1, 'served'), line(L9, B4, 25, 1, 'voided'),
    bill(B5, 5),
  ]) await as('cashier', q)
  await ok('setup: sale movements for sent/preparing/ready lines', 'server', `insert into stock_movements (store_id, stock_item_id, type, qty, ref_table, ref_id) values
    ('${s}','${bean}','sale',-36,'order_lines','${L1}'),
    ('${s}','${bean}','sale',-18,'order_lines','${L2}'),
    ('${s}','${bean}','sale',-18,'order_lines','${L4}'),
    ('${s}','${bean}','sale',-18,'order_lines','${L5}'),
    ('${s}','${bean}','sale',-18,'order_lines','${L7}')`)

  // Direct call to cmd_* is denied
  await denied('client cannot call cmd_pay_bill directly', 'owner', `select cmd_pay_bill('{}'::jsonb)`)
  await denied('client cannot call cmd_void_line directly', 'owner', `select cmd_void_line('{}'::jsonb)`)

  // set_discount
  await refused('set_discount: server denied (42501)', 'server', cmd('server', 'set_discount', { order_id: B1, discount_total: 10, reason: 'ลด' }), /only owner\/cashier/)
  await refused('set_discount: empty reason refused', 'cashier', cmd('cashier', 'set_discount', { order_id: B1, discount_total: 10, reason: '  ' }), /discount_needs_reason/)
  await refused('set_discount: negative refused', 'cashier', cmd('cashier', 'set_discount', { order_id: B1, discount_total: -5, reason: 'ลด' }), /bad_discount/)
  await refused('set_discount: exceeds subtotal refused', 'cashier', cmd('cashier', 'set_discount', { order_id: B1, discount_total: 500, reason: 'ลด' }), /discount_exceeds_total/)
  await ok('set_discount: cashier sets 15 baht discount on B1 (subtotal 205 -> total 190)', 'cashier',
    cmd('cashier', 'set_discount', { order_id: B1, discount_total: 15, reason: 'ลูกค้าประจำ' }))
  await eq('B1 discount_total / total updated', null, `select discount_total || '/' || total from orders where id='${B1}'`, '15.00/190.00')
  await eq('set_discount wrote audit_log', null, `select action || '/' || amount || '/' || reason from audit_log where ref_id='${B1}' and action='discount'`, 'discount/15.00/ลูกค้าประจำ')

  // void_line
  await ok('void_line: server voids unsent new line L3 without reason (Q5)', 'server',
    cmd('server', 'void_line', { order_id: B1, order_line_id: L3, reason: '' }))
  await eq('new line L3 voided, no audit_log, no stock movement', null,
    `select (select status::text from order_lines where id='${L3}') || '/' || (select count(*) from audit_log where ref_id='${L3}') || '/' || (select count(*) from stock_movements where ref_id='${L3}')`, 'voided/0/0')
  await refused('void_line: server denied on sent line L1 (42501)', 'server',
    cmd('server', 'void_line', { order_id: B1, order_line_id: L1, reason: 'ผิด' }), /only owner\/cashier/)
  await refused('void_line: cashier needs reason on sent line', 'cashier',
    cmd('cashier', 'void_line', { order_id: B1, order_line_id: L1, reason: '  ' }), /void_needs_reason/)
  const beanBeforeVoidSent = Number((await one(`select on_hand from stock_levels where stock_item_id='${bean}'`)).on_hand)
  const smL1 = (await one(`select id from stock_movements where ref_id='${L1}' and type='sale'`)).id
  const R_L1 = id(91)
  await ok('void_line: cashier voids sent line L1 -> returns sale_return +36 with client return_id (Q4)', 'cashier',
    cmd('cashier', 'void_line', { order_id: B1, order_line_id: L1, reason: 'ลูกค้าเปลี่ยนใจ', return_movements: [{ sale_id: smL1, return_id: R_L1 }] }))
  const beanAfterVoidSent = Number((await one(`select on_hand from stock_levels where stock_item_id='${bean}'`)).on_hand)
  if (beanAfterVoidSent - beanBeforeVoidSent === 36) { pass++; console.log('  ok   void_line sent returned +36 stock') } else { fail++; console.log('  FAIL stock delta =', beanAfterVoidSent - beanBeforeVoidSent) }
  await eq('void_line sent used client return_id', null,
    `select id = '${R_L1}' from stock_movements where ref_id='${L1}' and type='sale_return'`, true)
  await eq('void_line sent: audit_log waste=false', null,
    `select action || '/' || (detail->>'waste') || '/' || (detail->>'stock_returned') from audit_log where ref_id='${L1}' and action='void_line'`, 'void_line/false/true')
  await refused('void_line: cannot void already voided line L1', 'cashier',
    cmd('cashier', 'void_line', { order_id: B1, order_line_id: L1, reason: 'ซ้ำ' }), /line_locked/)

  // Q6: kitchen moved L7 ready -> server sees real status, does NOT return stock, logs waste (never waste movement)
  await ok('void_line: owner voids ready line L7 -> NO stock return, logs waste in audit_log', 'owner',
    cmd('owner', 'void_line', { order_id: B4, order_line_id: L7, reason: 'ทำหก' }))
  await eq('void_line ready: stock_movements has no sale_return and no waste', null,
    `select count(*)::int from stock_movements where ref_id='${L7}' and type in ('sale_return','waste')`, 0)
  await eq('void_line ready: audit_log waste=true', null,
    `select (detail->>'from_status') || '/' || (detail->>'waste') || '/' || (detail->>'stock_returned') from audit_log where ref_id='${L7}' and action='void_line'`, 'ready/true/false')
  await ok('void_line: cashier voids preparing line L2 -> NO stock return, logs waste', 'cashier',
    cmd('cashier', 'void_line', { order_id: B1, order_line_id: L2, reason: 'ลูกค้ารอนาน' }))
  await eq('void_line preparing: audit_log waste=true, no waste movement', null,
    `select (select count(*) from stock_movements where ref_id='${L2}' and type in ('sale_return','waste')) || '/' || (select detail->>'waste' from audit_log where ref_id='${L2}' and action='void_line')`, '0/true')

  // pay_bill
  await refused('pay_bill: server denied (42501)', 'server',
    cmd('server', 'pay_bill', { order_id: B4, expected_total: 70, payments: [{ id: P1, method: 'cash', amount: 70, tendered: 100 }] }), /only owner\/cashier/)
  await refused('pay_bill: empty bill B3 refused', 'cashier',
    cmd('cashier', 'pay_bill', { order_id: B3, expected_total: 0, payments: [] }), /pay_empty_bill/)
  // B1 still has L1 (sent), L2 (preparing), L3 (new)? Wait: L1-L3 were voided; add a temporary 'new' line on B4, test unsent_lines, then void it before paying B4
  const L_UNSENT = id(29)
  await ok('setup: unsent line on B4', 'server', line(L_UNSENT, B4, 30, 1, 'new'))
  await refused('pay_bill: unsent new line refused (unsent_lines)', 'cashier',
    cmd('cashier', 'pay_bill', { order_id: B4, expected_total: 100, payments: [{ id: P1, method: 'cash', amount: 100 }] }), /unsent_lines/)
  await ok('cleanup: drop unsent line on B4', 'server', cmd('server', 'void_line', { order_id: B4, order_line_id: L_UNSENT, reason: '' }))
  // On B4, L7 (50) and L9 (25) are voided; only L8 (70) is active!
  await refused('pay_bill: expected_total mismatch refused (Q8)', 'cashier',
    cmd('cashier', 'pay_bill', { order_id: B4, expected_total: 120, payments: [{ id: P1, method: 'cash', amount: 120 }] }), /total_mismatch/)
  await refused('pay_bill: payment sum mismatch refused', 'cashier',
    cmd('cashier', 'pay_bill', { order_id: B4, expected_total: 70, payments: [{ id: P1, method: 'cash', amount: 50 }] }), /payment_sum_mismatch/)
  // Split payment on B4 (cash 30 + promptpay 40 = 70, Q9)
  const payCmdId = `88000000-0000-0000-0000-${String(++cmdSeq).padStart(12, '0')}`
  const payCmdPayload = { id: payCmdId, type: 'pay_bill', store_id: s, device_id: devA, actor_id: U.cashier, created_at: '2026-12-02T10:05:00Z',
    order_id: B4, expected_total: 70, payments: [{ id: P1, method: 'cash', amount: 30, tendered: 50 }, { id: P2, method: 'promptpay', amount: 40, promptpay_ref: 'PP999' }] }
  await ok('pay_bill: cashier pays B4 with split cash + promptpay (Q9)', 'cashier', `select run_command(${lit(payCmdPayload)})`)
  await eq('B4 paid, total=70, closed_at set, 2 payments', null,
    `select (select status::text from orders where id='${B4}') || '/' || (select total from orders where id='${B4}') || '/' || (select closed_at is not null from orders where id='${B4}') || '/' || (select count(*) from payments where order_id='${B4}')`, 'paid/70.00/true/2')
  await eq('pay_bill idempotent resend returns same result', 'cashier',
    `select run_command(${lit(payCmdPayload)}) = (select result from commands where id='${payCmdId}')`, true)
  await refused('pay_bill: second tablet paying already paid B4 refused (Q8)', 'owner',
    cmd('owner', 'pay_bill', { order_id: B4, expected_total: 70, payments: [{ id: P3, method: 'cash', amount: 70 }] }), /bill_already_paid/)

  // cancel_bill
  await refused('cancel_bill: server denied (42501)', 'server',
    cmd('server', 'cancel_bill', { order_id: B2, reason: 'ผิดโต๊ะ' }), /only owner\/cashier/)
  await refused('cancel_bill: empty reason refused', 'cashier',
    cmd('cashier', 'cancel_bill', { order_id: B2, reason: '  ' }), /cancel_needs_reason/)
  await refused('cancel_bill: paid bill B4 refused (bill_locked)', 'owner',
    cmd('owner', 'cancel_bill', { order_id: B4, reason: 'ผิด' }), /bill_locked/)
  // Open unpaid bill B5 has a manual payment row (e.g. legacy partial/in-flight) -> cancel_has_payment
  await ok('setup: payment on B5', 'cashier', `insert into payments (id, store_id, order_id, method, amount) values ('${P4}','${s}','${B5}','cash',20)`)
  await refused('cancel_bill: bill with payment refused (Q1)', 'cashier',
    cmd('cashier', 'cancel_bill', { order_id: B5, reason: 'ยกเลิก' }), /cancel_has_payment/)
  // Happy path cancel_bill on B2 (has sent L4 with -18g, preparing L5 with -18g, new L6)
  const beanBeforeCancel = Number((await one(`select on_hand from stock_levels where stock_item_id='${bean}'`)).on_hand)
  await ok('cancel_bill: cashier cancels B2 -> voids lines, returns sent L4 +18g, logs preparing L5 waste, audit_log cancel_bill', 'cashier',
    cmd('cashier', 'cancel_bill', { order_id: B2, reason: 'ลูกค้าขอยกเลิกทั้งหมด' }))
  const beanAfterCancel = Number((await one(`select on_hand from stock_levels where stock_item_id='${bean}'`)).on_hand)
  if (beanAfterCancel - beanBeforeCancel === 18) { pass++; console.log('  ok   cancel_bill returned +18 for sent L4 only') } else { fail++; console.log('  FAIL cancel stock delta =', beanAfterCancel - beanBeforeCancel) }
  await eq('B2 cancelled and all lines voided', null,
    `select (select status::text from orders where id='${B2}') || '/' || (select count(*) from order_lines where order_id='${B2}' and status::text <> 'voided')`, 'cancelled/0')
  await eq('B2 audit_log cancel_bill + L5 waste audit_log', null,
    `select (select count(*) from audit_log where ref_id='${B2}' and action='cancel_bill') || '/' || (select count(*) from audit_log where ref_id='${L5}' and action='void_line' and (detail->>'waste')::boolean)`, '1/1')
  await refused('set_discount on cancelled bill B2 refused', 'owner',
    cmd('owner', 'set_discount', { order_id: B2, discount_total: 5, reason: 'ลด' }), /bill_locked/)
}

console.log('0009 staff username + first/last name')
{
  const id = (n) => `99000000-0000-0000-0000-${String(n).padStart(12, '0')}`
  const SU1 = id(1), SU2 = id(2), SU3 = id(3), SU4 = id(4), SU5 = id(5)
  await db.exec(`insert into auth.users values ('${SU1}','somchai@homprippri.local'),('${SU2}','a.b_c-1@homprippri.local'),('${SU3}','max32@homprippri.local'),('${SU4}','null1@test'),('${SU5}','null2@test')`)

  // Valid usernames and full names
  await ok('owner sets username and names on profile', 'owner',
    `insert into profiles (user_id, store_id, display_name, username, first_name, last_name, role) values ('${SU1}','${s}','สมชาย','somchai','สมชาย','ใจดี','cashier')`)
  await ok('username allows dot, underscore, hyphen in middle', 'owner',
    `insert into profiles (user_id, store_id, display_name, username, first_name, last_name, role) values ('${SU2}','${s}','เอ','a.b_c-1','เอ','บี','server')`)
  await ok('username allows 32 characters', 'owner',
    `insert into profiles (user_id, store_id, display_name, username, first_name, last_name, role) values ('${SU3}','${s}','ยาว','${'a'.repeat(32)}','ยาว','มาก','server')`)
  await ok('multiple profiles with null username allowed', 'owner',
    `insert into profiles (user_id, store_id, display_name, username, role) values ('${SU4}','${s}','ว่าง1',null,'server'),('${SU5}','${s}','ว่าง2',null,'server')`)

  // Invalid usernames rejected by profiles_username_chk
  for (const [label, bad] of [
    ['too short (2 chars)', `'ab'`],
    ['too long (33 chars)', `'${'a'.repeat(33)}'`],
    ['uppercase letters', `'Somchai'`],
    ['leading dot', `'.somchai'`],
    ['leading underscore', `'_somchai'`],
    ['leading hyphen', `'-somchai'`],
    ['consecutive dots', `'som..chai'`],
    ['trailing dot', `'somchai.'`],
    ['contains @', `'a@b'`],
    ['contains space', `'som chai'`],
    ['Thai characters', `'สมชาย'`],
    ['trailing newline', `'somchai' || chr(10)`],
  ]) {
    await refused(`invalid username (${label})`, 'owner',
      `update profiles set username = ${bad} where user_id = '${SU4}'`, /profiles_username_chk/)
  }

  // Case-insensitive uniqueness
  await eq('profiles_username_uq indexes lower(username) where not null', null,
    `select indexdef ~ 'lower\\(username\\)' and indexdef ~ 'username IS NOT NULL' from pg_indexes where indexname = 'profiles_username_uq'`, true)
  await refused('duplicate username rejected', 'owner',
    `update profiles set username = 'somchai' where user_id = '${SU4}'`, /profiles_username_uq/)

  // Column-level SELECT grants: new columns readable, PIN secrets still hidden
  await ok('server selects username, first_name, last_name from profiles', 'server',
    `select user_id, store_id, display_name, username, first_name, last_name, role, active, created_at, updated_at, synced_at from profiles`)
  await eq('new columns return expected values', 'server',
    `select username || '/' || first_name || '/' || last_name from profiles where user_id = '${SU1}'`, 'somchai/สมชาย/ใจดี')
  await denied('pin_hash still hidden after 0009', 'server', `select pin_hash from profiles`)
  await denied('pin_fail_count still hidden after 0009', 'server', `select pin_fail_count from profiles`)
  await denied('pin_locked_until still hidden after 0009', 'server', `select pin_locked_until from profiles`)
  await denied('select * from profiles still denied', 'server', `select * from profiles`)
}

console.log('0010 atomic staff profile trigger on auth.users')
{
  const id = (n) => `9a000000-0000-0000-0000-${String(n).padStart(12, '0')}`
  const lit = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`
  const T1 = id(1), T2 = id(2), T3 = id(3), T4 = id(4), T5 = id(5), T6 = id(6), T7 = id(7), T8 = id(8), T9 = id(9), T10 = id(10)

  // Helper simulating GoTrue admin.createUser transaction: INSERT auth.users, then UPDATE raw_app_meta_data
  async function gotrueCreate(userId, email, staffProfile) {
    await db.exec('begin')
    try {
      await db.exec(`insert into auth.users (id, email, raw_app_meta_data) values ('${userId}', '${email}', '{"provider":"email","providers":["email"]}'::jsonb)`)
      await db.exec(`update auth.users set raw_app_meta_data = raw_app_meta_data || ${lit({ staff_profile: staffProfile })} where id = '${userId}'`)
      await db.exec('commit')
    } catch (e) {
      await db.exec('rollback')
      throw e
    }
  }
  async function expectRollback(name, fn, re) {
    try {
      await fn()
      fail++; console.log('  FAIL', name, '=> was allowed')
    } catch (e) {
      if (re.test(e.message)) { pass++; console.log('  ok  ', name, '=>', e.message) }
      else { fail++; console.log('  FAIL', name, '=> wrong error:', e.message) }
    }
  }

  // 1. Happy path via GoTrue 2-step transaction (INSERT + UPDATE raw_app_meta_data)
  try {
    await gotrueCreate(T1, 'noi@homprippri.local', {
      store_id: s, username: 'noi', first_name: 'น้อย', last_name: 'สุขใจ', display_name: 'พี่น้อย', role: 'cashier',
    })
    pass++; console.log('  ok   GoTrue tx creates auth.users + profiles atomically')
  } catch (e) { fail++; console.log('  FAIL GoTrue tx creates staff =>', e.message) }
  await eq('0010 profile created with exact fields', null,
    `select store_id || '/' || username || '/' || first_name || '/' || last_name || '/' || display_name || '/' || role::text || '/' || active from profiles where user_id = '${T1}'`,
    `${s}/noi/น้อย/สุขใจ/พี่น้อย/cashier/true`)

  // Subsequent unrelated raw_app_meta_data update must not fail or re-insert
  await ok('unrelated raw_app_meta_data update after creation is a no-op', null,
    `update auth.users set raw_app_meta_data = raw_app_meta_data || '{"providers":["email"]}'::jsonb where id = '${T1}'`)

  // 2. Happy path via single-statement INSERT with display_name omitted (defaults to first_name)
  await ok('single INSERT with staff_profile creates profile and defaults display_name to first_name', null,
    `insert into auth.users (id, email, raw_app_meta_data) values ('${T2}', 'somsri@homprippri.local', ${lit({
      staff_profile: { store_id: s, username: 'somsri', first_name: 'สมศรี', last_name: 'มานะ', role: 'server' },
    })})`)
  await eq('0010 display_name defaults to first_name', null,
    `select display_name || '/' || role::text from profiles where user_id = '${T2}'`, 'สมศรี/server')

  // 3. Duplicate username in GoTrue tx -> fails AND rolls back auth.users (zero orphan account)
  await expectRollback('duplicate username in GoTrue tx rolls back auth.users', () =>
    gotrueCreate(T3, 'noi@homprippri.local', {
      store_id: s, username: 'noi', first_name: 'น้อย2', last_name: 'ซ้ำ', role: 'server',
    }), /profiles_username_uq/)
  await eq('no orphan auth.users left after duplicate username (GoTrue tx)', null,
    `select count(*)::int from auth.users where id = '${T3}'`, 0)

  // 4. Duplicate username on single INSERT -> fails AND rolls back auth.users
  await refused('duplicate username on single INSERT rolls back auth.users', null,
    `insert into auth.users (id, email, raw_app_meta_data) values ('${T4}', 'somchai@homprippri.local', ${lit({
      staff_profile: { store_id: s, username: 'somchai', first_name: 'ซ้ำ', last_name: 'ซ้ำ', role: 'server' },
    })})`, /profiles_username_uq/)
  await eq('no orphan auth.users left after duplicate username (single INSERT)', null,
    `select count(*)::int from auth.users where id = '${T4}'`, 0)

  // 5. Non-existent store_id FK failure -> rolls back auth.users
  await expectRollback('missing store_id FK failure rolls back auth.users', () =>
    gotrueCreate(T5, 'ghost@homprippri.local', {
      store_id: 'ffffffff-ffff-ffff-ffff-ffffffffffff', username: 'ghost', first_name: 'ผี', last_name: 'ไม่มีร้าน', role: 'server',
    }), /profiles_store_id_fkey|foreign key/)
  await eq('no orphan auth.users left after FK failure', null,
    `select count(*)::int from auth.users where id = '${T5}'`, 0)

  // 6. Forbidden role 'owner' -> rolls back auth.users
  await expectRollback('owner role in staff_profile rejected and rolls back auth.users', () =>
    gotrueCreate(T6, 'evil@homprippri.local', {
      store_id: s, username: 'evil', first_name: 'ปลอม', last_name: 'สิทธิ์', role: 'owner',
    }), /role must be cashier or server/)
  await eq('no orphan auth.users left after forbidden role', null,
    `select count(*)::int from auth.users where id = '${T6}'`, 0)

  // 7. Invalid username format (profiles_username_chk) -> rolls back auth.users
  await expectRollback('invalid username format rejected and rolls back auth.users', () =>
    gotrueCreate(T7, 'ab@homprippri.local', {
      store_id: s, username: 'ab', first_name: 'สั้น', last_name: 'ไป', role: 'server',
    }), /profiles_username_chk/)
  await eq('no orphan auth.users left after invalid username', null,
    `select count(*)::int from auth.users where id = '${T7}'`, 0)

  // 8. Email / username mismatch -> rolls back auth.users
  await expectRollback('email/username mismatch rejected and rolls back auth.users', () =>
    gotrueCreate(T8, 'other@homprippri.local', {
      store_id: s, username: 'mismatch', first_name: 'ไม่', last_name: 'ตรง', role: 'server',
    }), /email mismatch/)
  await eq('no orphan auth.users left after email mismatch', null,
    `select count(*)::int from auth.users where id = '${T8}'`, 0)

  // 9. Empty first_name -> rolls back auth.users
  await expectRollback('empty first_name rejected and rolls back auth.users', () =>
    gotrueCreate(T9, 'noname@homprippri.local', {
      store_id: s, username: 'noname', first_name: '   ', last_name: 'มีนามสกุล', role: 'server',
    }), /valid first_name/)
  await eq('no orphan auth.users left after empty first_name', null,
    `select count(*)::int from auth.users where id = '${T9}'`, 0)

  // 10. Non-staff auth.users insert (no staff_profile) still succeeds without auto-creating profile
  await ok('non-staff auth.users insert without staff_profile succeeds', null,
    `insert into auth.users (id, email, raw_app_meta_data) values ('${T10}', 'owner2@example.com', '{"provider":"email"}'::jsonb)`)
  await eq('non-staff auth.users has no auto-created profile', null,
    `select count(*)::int from profiles where user_id = '${T10}'`, 0)

  // 11. Trigger function is not callable by authenticated or anon; readiness RPC is service_role only
  await denied('authenticated cannot call create_staff_profile_from_auth()', 'owner', `select create_staff_profile_from_auth()`)
  await denied('owner cannot call staff_profile_trigger_ready()', 'owner', `select staff_profile_trigger_ready()`)
  await denied('cashier cannot call staff_profile_trigger_ready()', 'cashier', `select staff_profile_trigger_ready()`)
  await denied('server cannot call staff_profile_trigger_ready()', 'server', `select staff_profile_trigger_ready()`)

  await db.exec(`set role service_role`)
  try {
    const ready = (await db.query(`select staff_profile_trigger_ready() as ok`)).rows[0].ok
    if (ready === true) { pass++; console.log('  ok   service_role calls staff_profile_trigger_ready() = true') }
    else { fail++; console.log('  FAIL service_role staff_profile_trigger_ready() =', ready) }
  } finally {
    await db.exec(`reset role`)
  }

  // Disabling the trigger makes staff_profile_trigger_ready() return false
  await db.exec(`alter table auth.users disable trigger trg_auth_users_create_staff_profile`)
  await db.exec(`set role service_role`)
  try {
    const readyDisabled = (await db.query(`select staff_profile_trigger_ready() as ok`)).rows[0].ok
    if (readyDisabled === false) { pass++; console.log('  ok   staff_profile_trigger_ready() = false when trigger disabled') }
    else { fail++; console.log('  FAIL staff_profile_trigger_ready() when disabled =', readyDisabled) }
  } finally {
    await db.exec(`reset role`)
    await db.exec(`alter table auth.users enable trigger trg_auth_users_create_staff_profile`)
  }
}

console.log('0011 KDS stations, kds_config, and print_jobs')
{
  const coffeeCat = (await one(`select id, station from categories where name='กาแฟ'`))
  if (coffeeCat.station === 'kitchen') { pass++; console.log('  ok   categories.station defaults to kitchen') }
  else { fail++; console.log('  FAIL categories.station default =', coffeeCat.station) }

  await ok('owner maps category to bar', 'owner', `update categories set station = 'bar' where id = '${coffeeCat.id}'`)
  await ok('owner maps category to none', 'owner', `update categories set station = 'none' where id = '${coffeeCat.id}'`)
  await ok('owner maps category back to bar', 'owner', `update categories set station = 'bar' where id = '${coffeeCat.id}'`)
  await refused('invalid category station rejected', 'owner',
    `update categories set station = 'prep' where id = '${coffeeCat.id}'`, /categories_station_check/)
  await denied('cashier cannot change category station', 'cashier',
    `update categories set station = 'kitchen' where id = '${coffeeCat.id}'`)
  await denied('server cannot change category station', 'server',
    `update categories set station = 'kitchen' where id = '${coffeeCat.id}'`)

  // stores.kds_config default + RLS (all staff read, owner-only update)
  await eq('server reads default kds_config', 'server',
    `select (kds_config->'kitchen'->>'mode') || '/' || (kds_config->'bar'->>'mode') || '/' || (kds_config->'receipt'->>'enabled') || '/' || (kds_config->'kitchen'->>'printer_port') from stores where id = '${s}'`,
    'both/both/true/9100')
  await eq('cashier reads kds_config', 'cashier',
    `select jsonb_typeof(kds_config) from stores where id = '${s}'`, 'object')
  await denied('server cannot update stores.kds_config', 'server',
    `update stores set kds_config = '{"kitchen":{"mode":"kds","printer_host":"","printer_port":9100}}'::jsonb where id = '${s}'`)
  await denied('cashier cannot update stores.kds_config', 'cashier',
    `update stores set kds_config = '{"kitchen":{"mode":"kds","printer_host":"","printer_port":9100}}'::jsonb where id = '${s}'`)
  await refused('stores.kds_config rejects non-object jsonb', 'owner',
    `update stores set kds_config = '[]'::jsonb where id = '${s}'`, /stores_kds_config_object_chk/)
  await ok('owner updates stores.kds_config', 'owner',
    `update stores set kds_config = '{"kitchen":{"mode":"both","printer_host":"192.168.1.50","printer_port":9100},"bar":{"mode":"kds","printer_host":"","printer_port":9100},"receipt":{"enabled":true,"printer_host":"192.168.1.40","printer_port":9100}}'::jsonb where id = '${s}'`)

  // print_jobs extensions: kitchen_ticket, bar_ticket, receipt, test + station + error + printed_at + guard trigger
  const PJ_K = '91000000-0000-0000-0000-000000000001'
  const PJ_B = '91000000-0000-0000-0000-000000000002'
  const PJ_T = '91000000-0000-0000-0000-000000000003'
  const PJ_R = '91000000-0000-0000-0000-000000000004'
  const PJ_S = '91000000-0000-0000-0000-000000000005'
  const S2 = '40000000-0000-0000-0000-000000000002'
  async function asService(name, q) {
    await db.exec(`reset role; set role service_role`)
    try { await db.query(q); pass++; console.log('  ok  ', name) }
    catch (e) { fail++; console.log('  FAIL', name, '=>', e.message) }
    finally { await db.exec(`reset role`) }
  }

  await ok('server inserts pending kitchen_ticket print job', 'server',
    `insert into print_jobs (id, store_id, kind, station, order_id, payload) values ('${PJ_K}','${s}','kitchen_ticket','kitchen','${O1}','{"items":[]}'::jsonb)`)
  await ok('server inserts pending bar_ticket print job', 'server',
    `insert into print_jobs (id, store_id, kind, station, order_id, payload) values ('${PJ_B}','${s}','bar_ticket','bar','${O1}','{"items":[]}'::jsonb)`)
  await ok('cashier inserts pending receipt print job', 'cashier',
    `insert into print_jobs (id, store_id, kind, station, order_id, payload) values ('${PJ_R}','${s}','receipt','receipt','${O1}','{"items":[]}'::jsonb)`)
  await refused('server cannot insert test print job', 'server',
    `insert into print_jobs (store_id, kind, station, order_id, payload) values ('${s}','test','kitchen',null,'{}'::jsonb)`, /only owner can enqueue test print jobs/)
  await refused('cashier cannot insert test print job', 'cashier',
    `insert into print_jobs (store_id, kind, station, order_id, payload) values ('${s}','test','receipt',null,'{}'::jsonb)`, /only owner can enqueue test print jobs/)
  await ok('owner inserts test print job without order_id', 'owner',
    `insert into print_jobs (id, store_id, kind, station, order_id, payload) values ('${PJ_T}','${s}','test','receipt',null,'{"station":"receipt"}'::jsonb)`)
  await asService('service_role can insert test print job',
    `insert into print_jobs (id, store_id, kind, station, order_id, payload) values ('${PJ_S}','${s}','test','kitchen',null,'{"station":"kitchen"}'::jsonb)`)

  await refused('client cannot insert pre-printed print job', 'owner',
    `insert into print_jobs (store_id, kind, station, payload, status) values ('${s}','kitchen_ticket','kitchen','{}'::jsonb,'printed')`, /new print job must start as pending/)
  await refused('client cannot insert print job with error set', 'owner',
    `insert into print_jobs (store_id, kind, station, payload, error) values ('${s}','kitchen_ticket','kitchen','{}'::jsonb,'boom')`, /new print job must start as pending/)
  await refused('print_jobs rejects unknown kind', 'owner',
    `insert into print_jobs (store_id, kind, payload) values ('${s}','label','{}'::jsonb)`, /print_jobs_kind_check/)
  await refused('print_jobs rejects invalid station', 'owner',
    `insert into print_jobs (store_id, kind, station, payload) values ('${s}','test','prep','{}'::jsonb)`, /print_jobs_station_check/)
  try {
    await db.exec(`reset role; set role service_role`)
    await db.query(`insert into print_jobs (store_id, kind, station, payload, status) values ('${s}','test','kitchen','{}'::jsonb,'queued')`)
    fail++; console.log('  FAIL print_jobs rejects unknown status => was allowed')
  } catch (e) {
    if (/print_jobs_status_check/.test(e.message)) { pass++; console.log('  ok   print_jobs rejects unknown status =>', e.message) }
    else { fail++; console.log('  FAIL print_jobs rejects unknown status => wrong error:', e.message) }
  } finally { await db.exec(`reset role`) }
  await denied('staff cannot insert print_jobs for another store', 'owner',
    `insert into print_jobs (store_id, kind, station, payload) values ('${S2}','test','kitchen','{}'::jsonb)`)

  // Clients cannot update status/error/printed_at; only service_role can claim ('printing') and mark printed/failed
  await refused('cashier cannot mark print job failed', 'cashier',
    `update print_jobs set status = 'failed', error = 'connection timeout' where id = '${PJ_T}'`, /only print service can update print job status/)
  await refused('owner cannot mark print job printed', 'owner',
    `update print_jobs set status = 'printed', printed_at = now() where id = '${PJ_K}'`, /only print service can update print job status/)
  await refused('server cannot set print job error', 'server',
    `update print_jobs set error = 'spoof' where id = '${PJ_K}'`, /only print service can update print job status/)
  await refused('owner cannot call print_jobs_guard directly', 'owner',
    `select print_jobs_guard()`, /permission denied/)

  await asService('service_role claims pending job -> printing',
    `update print_jobs set status = 'printing' where id = '${PJ_K}' and store_id = '${s}' and status = 'pending'`)
  await eq('claimed job has printing status', 'server',
    `select status from print_jobs where id = '${PJ_K}'`, 'printing')
  await refused('owner cannot reset printing job back to pending', 'owner',
    `update print_jobs set status = 'pending' where id = '${PJ_K}'`, /only print service can update print job status/)
  await refused('upserting stale pending row cannot reset printing job back to pending', 'server',
    `insert into print_jobs (id, store_id, kind, station, order_id, payload, status) values ('${PJ_K}','${s}','kitchen_ticket','kitchen','${O1}','{"items":[]}'::jsonb,'pending') on conflict (id) do update set status = excluded.status`, /only print service can update print job status/)

  await asService('service_role marks printing job -> printed with printed_at',
    `update print_jobs set status = 'printed', error = null, printed_at = now() where id = '${PJ_K}'`)
  await asService('service_role marks test job -> failed with error',
    `update print_jobs set status = 'failed', error = 'connection timeout' where id = '${PJ_T}'`)
  await asService('service_role claims receipt job -> printing (kept to test rollback refusal)',
    `update print_jobs set status = 'printing' where id = '${PJ_R}'`)

  await refused('cashier cannot reset printed job back to pending', 'cashier',
    `update print_jobs set status = 'pending', printed_at = null where id = '${PJ_K}'`, /only print service can update print job status/)
  await refused('server cannot reset printed job back to pending via explicit update', 'server',
    `update print_jobs set status = 'pending', printed_at = null where id = '${PJ_K}'`, /only print service can update print job status/)
  await ok('offline resend of already-printed print job via ON CONFLICT DO NOTHING succeeds', 'server',
    `insert into print_jobs (id, store_id, kind, station, order_id, payload, status) values ('${PJ_K}','${s}','kitchen_ticket','kitchen','${O1}','{"items":[]}'::jsonb,'pending') on conflict (id) do nothing`)
  await eq('already-printed print job preserves status = printed after ON CONFLICT DO NOTHING resend', 'server',
    `select status from print_jobs where id = '${PJ_K}'`, 'printed')
  await refused('owner cannot reset failed job back to pending', 'owner',
    `update print_jobs set status = 'pending', error = null where id = '${PJ_T}'`, /only print service can update print job status/)
  await ok('client can soft-delete pending print job without touching status/printed_at/error', 'owner',
    `update print_jobs set deleted_at = now() where id = '${PJ_B}'`)
}

console.log('0012 stock ops, weighted avg_cost trigger & expiry_alert_days')
{
  // stores.expiry_alert_days default, range check (1-90), and owner-only update RLS
  await eq('server reads default expiry_alert_days = 7', 'server',
    `select expiry_alert_days from stores where id = '${s}'`, 7)
  await eq('cashier reads default expiry_alert_days = 7', 'cashier',
    `select expiry_alert_days from stores where id = '${s}'`, 7)
  await denied('server cannot update expiry_alert_days', 'server',
    `update stores set expiry_alert_days = 14 where id = '${s}'`)
  await denied('cashier cannot update expiry_alert_days', 'cashier',
    `update stores set expiry_alert_days = 14 where id = '${s}'`)
  await refused('expiry_alert_days = 0 rejected', 'owner',
    `update stores set expiry_alert_days = 0 where id = '${s}'`, /stores_expiry_alert_days_chk/)
  await refused('expiry_alert_days = 91 rejected', 'owner',
    `update stores set expiry_alert_days = 91 where id = '${s}'`, /stores_expiry_alert_days_chk/)
  await ok('owner updates expiry_alert_days to 14', 'owner',
    `update stores set expiry_alert_days = 14 where id = '${s}'`)
  await eq('expiry_alert_days persisted as 14', 'cashier',
    `select expiry_alert_days from stores where id = '${s}'`, 14)

  const SI1 = '92000000-0000-0000-0000-000000000001'
  const SI2 = '92000000-0000-0000-0000-000000000002'
  const SUP1 = '93000000-0000-0000-0000-000000000001'
  const PUR1 = '94000000-0000-0000-0000-000000000001'
  const PUR2 = '94000000-0000-0000-0000-000000000002'
  const PL1 = '95000000-0000-0000-0000-000000000001'
  const PL2 = '95000000-0000-0000-0000-000000000002'
  const PL3 = '95000000-0000-0000-0000-000000000003'
  const PL4 = '95000000-0000-0000-0000-000000000004'
  const SM1 = '96000000-0000-0000-0000-000000000001'
  const SM2 = '96000000-0000-0000-0000-000000000002'
  const SM3 = '96000000-0000-0000-0000-000000000003'

  await ok('owner creates stock items for 0012 test', 'owner',
    `insert into stock_items (id, store_id, name, unit, avg_cost, track_expiry) values
      ('${SI1}','${s}','น้ำเชื่อม','ml',10.0000,true),
      ('${SI2}','${s}','พุดดิ้ง','ชิ้น',50.0000,true)`)
  await ok('owner creates supplier', 'owner',
    `insert into suppliers (id, store_id, name, phone) values ('${SUP1}','${s}','ร้านส่งเอ','0811112222')`)
  await denied('cashier cannot update stock_items.avg_cost directly', 'cashier',
    `update stock_items set avg_cost = 99 where id = '${SI1}'`)

  // Zero starting stock: owner purchase resets avg_cost to new.unit_cost
  await ok('owner creates purchase header', 'owner',
    `insert into purchases (id, store_id, supplier_id, purchased_on, created_by) values ('${PUR1}','${s}','${SUP1}','2026-12-04','${U.owner}')`)
  await ok('owner creates purchase line 1', 'owner',
    `insert into purchase_lines (id, store_id, purchase_id, stock_item_id, qty, unit_cost, expires_on) values ('${PL1}','${s}','${PUR1}','${SI1}',5,24.5000,'2026-12-20')`)
  await ok('owner purchase movement (prev_qty = 0 -> resets avg_cost to 24.5000)', 'owner',
    `insert into stock_movements (id, store_id, stock_item_id, type, qty, unit_cost, expires_on, ref_table, ref_id, created_by)
     values ('${SM1}','${s}','${SI1}','purchase',5,24.5000,'2026-12-20','purchase_lines','${PL1}','${U.owner}')`)
  await eq('SI1 avg_cost reset to 24.5000', 'cashier',
    `select avg_cost::text from stock_items where id = '${SI1}'`, '24.5000')

  // Positive starting stock: cashier purchase updates avg_cost atomically via SECURITY DEFINER trigger
  await ok('cashier creates purchase header', 'cashier',
    `insert into purchases (id, store_id, supplier_id, purchased_on, created_by) values ('${PUR2}','${s}',null,'2026-12-04','${U.cashier}')`)
  await ok('cashier creates purchase line 2', 'cashier',
    `insert into purchase_lines (id, store_id, purchase_id, stock_item_id, qty, unit_cost, expires_on) values ('${PL2}','${s}','${PUR2}','${SI1}',10,30.0000,'2026-12-25')`)
  await ok('cashier purchase movement updates avg_cost via trigger', 'cashier',
    `insert into stock_movements (id, store_id, stock_item_id, type, qty, unit_cost, expires_on, ref_table, ref_id, created_by)
     values ('${SM2}','${s}','${SI1}','purchase',10,30.0000,'2026-12-25','purchase_lines','${PL2}','${U.cashier}')`)
  // (5 * 24.5000 + 10 * 30.0000) / 15 = 422.5 / 15 = 28.1667
  await eq('SI1 avg_cost weighted avg = 28.1667 after cashier purchase', 'owner',
    `select avg_cost::text from stock_items where id = '${SI1}'`, '28.1667')

  // Offline resend via ON CONFLICT DO NOTHING must not fire trigger again
  await ok('cashier offline resend of purchase movement (ON CONFLICT DO NOTHING) succeeds', 'cashier',
    `insert into stock_movements (id, store_id, stock_item_id, type, qty, unit_cost, expires_on, ref_table, ref_id, created_by)
     values ('${SM2}','${s}','${SI1}','purchase',10,30.0000,'2026-12-25','purchase_lines','${PL2}','${U.cashier}')
     on conflict (id) do nothing`)
  await eq('SI1 avg_cost unchanged at 28.1667 after duplicate resend', 'owner',
    `select avg_cost::text from stock_items where id = '${SI1}'`, '28.1667')

  // Zero-cost bonus purchase (unit_cost = 0) reduces weighted avg properly
  await ok('cashier purchase line 3 with unit_cost = 0', 'cashier',
    `insert into purchase_lines (id, store_id, purchase_id, stock_item_id, qty, unit_cost) values ('${PL3}','${s}','${PUR2}','${SI1}',5,0)`)
  await ok('cashier purchase movement with unit_cost = 0', 'cashier',
    `insert into stock_movements (id, store_id, stock_item_id, type, qty, unit_cost, ref_table, ref_id, created_by)
     values ('${SM3}','${s}','${SI1}','purchase',5,0,'purchase_lines','${PL3}','${U.cashier}')`)
  // (15 * 28.1667 + 5 * 0) / 20 = 422.5005 / 20 = 21.125025 -> 21.1250
  await eq('SI1 avg_cost = 21.1250 after zero-cost bonus', 'owner',
    `select avg_cost::text from stock_items where id = '${SI1}'`, '21.1250')

  // Negative starting stock: sale -3 then cashier purchase +10 @ 40 -> resets avg_cost to 40.0000
  await ok('server sells 3 of SI2 (negative stock -3)', 'server',
    `insert into stock_movements (store_id, stock_item_id, type, qty, ref_table, ref_id, created_by)
     values ('${s}','${SI2}','sale',-3,'order_lines','${L1}','${U.server}')`)
  await ok('cashier purchase line 4 on SI2', 'cashier',
    `insert into purchase_lines (id, store_id, purchase_id, stock_item_id, qty, unit_cost) values ('${PL4}','${s}','${PUR2}','${SI2}',10,40.0000)`)
  await ok('cashier purchase on negative stock resets avg_cost to 40.0000', 'cashier',
    `insert into stock_movements (store_id, stock_item_id, type, qty, unit_cost, ref_table, ref_id, created_by)
     values ('${s}','${SI2}','purchase',10,40.0000,'purchase_lines','${PL4}','${U.cashier}')`)
  await eq('SI2 avg_cost reset to 40.0000 from negative stock', 'owner',
    `select avg_cost::text from stock_items where id = '${SI2}'`, '40.0000')

  // stock_movements constraints & role permissions for waste / adjust / stocktake / purchase
  await ok('cashier records waste (-2)', 'cashier',
    `insert into stock_movements (store_id, stock_item_id, type, qty, reason, created_by) values ('${s}','${SI2}','waste',-2,'หมดอายุ','${U.cashier}')`)
  await refused('waste qty = 0 rejected', 'cashier',
    `insert into stock_movements (store_id, stock_item_id, type, qty, reason) values ('${s}','${SI2}','waste',0,'เสีย')`, /stock_movements_qty_sign/)
  await refused('waste qty > 0 rejected', 'cashier',
    `insert into stock_movements (store_id, stock_item_id, type, qty, reason) values ('${s}','${SI2}','waste',2,'เสีย')`, /stock_movements_qty_sign/)
  await refused('purchase qty = 0 rejected', 'cashier',
    `insert into stock_movements (store_id, stock_item_id, type, qty, unit_cost) values ('${s}','${SI2}','purchase',0,10)`, /stock_movements_qty_sign/)
  await refused('purchase qty < 0 rejected', 'cashier',
    `insert into stock_movements (store_id, stock_item_id, type, qty, unit_cost) values ('${s}','${SI2}','purchase',-1,10)`, /stock_movements_qty_sign/)
  await refused('negative unit_cost rejected', 'cashier',
    `insert into stock_movements (store_id, stock_item_id, type, qty, unit_cost) values ('${s}','${SI2}','purchase',1,-0.01)`, /stock_movements_unit_cost_chk/)
  await ok('cashier records positive adjust (+2)', 'cashier',
    `insert into stock_movements (store_id, stock_item_id, type, qty, reason, created_by) values ('${s}','${SI2}','adjust',2,'นับเกิน','${U.cashier}')`)
  await ok('cashier records negative adjust (-1)', 'cashier',
    `insert into stock_movements (store_id, stock_item_id, type, qty, reason, created_by) values ('${s}','${SI2}','adjust',-1,'ทำหก','${U.cashier}')`)
  await refused('adjust qty = 0 rejected', 'cashier',
    `insert into stock_movements (store_id, stock_item_id, type, qty, reason) values ('${s}','${SI2}','adjust',0,'ไม่เปลี่ยน')`, /stock_movements_qty_sign/)
  await ok('cashier records stocktake (+1)', 'cashier',
    `insert into stock_movements (store_id, stock_item_id, type, qty, reason, created_by) values ('${s}','${SI2}','stocktake',1,'นับสต็อก','${U.cashier}')`)
  await refused('stocktake qty = 0 rejected', 'cashier',
    `insert into stock_movements (store_id, stock_item_id, type, qty, reason) values ('${s}','${SI2}','stocktake',0,'นับสต็อก')`, /stock_movements_qty_sign/)
  await denied('server cannot insert waste movement', 'server',
    `insert into stock_movements (store_id, stock_item_id, type, qty, reason) values ('${s}','${SI2}','waste',-1,'เสีย')`)
  await denied('server cannot insert adjust movement', 'server',
    `insert into stock_movements (store_id, stock_item_id, type, qty, reason) values ('${s}','${SI2}','adjust',1,'ปรับ')`)
  await denied('server cannot insert stocktake movement', 'server',
    `insert into stock_movements (store_id, stock_item_id, type, qty, reason) values ('${s}','${SI2}','stocktake',1,'นับ')`)

  // Trigger function execute privileges revoked from all client roles
  await refused('owner cannot call update_avg_cost_on_purchase directly', 'owner',
    `select update_avg_cost_on_purchase()`, /permission denied/)
  await refused('cashier cannot call update_avg_cost_on_purchase directly', 'cashier',
    `select update_avg_cost_on_purchase()`, /permission denied/)
  await refused('server cannot call update_avg_cost_on_purchase directly', 'server',
    `select update_avg_cost_on_purchase()`, /permission denied/)
}

console.log('0013 step 7 report RPCs, math, timezone & role guards')
{
  const id = (n) => `9d000000-0000-0000-0000-${String(n).padStart(12, '0')}`
  const devA = (await one(`select id from devices where code='A'`)).id
  const catCoffee = (await one(`select id from categories where name='กาแฟ'`)).id
  const cakeMenu = (await one(`select id from menu_items where name='ชีสเค้ก'`)).id
  const modGroupMilk = (await one(`select id from modifier_groups where name='ชนิดนม'`)).id
  const SI_R = id(1), M_SPEC = id(2), M_FREE = id(3), REC_R = id(4), MOD_R = id(5), ME_R = id(6)
  const SH1 = id(11), SH2 = id(12)
  const O_PAID = id(21), O_VOID = id(22), O_CANC = id(23), O_OTHER = id(24)
  const L_SPEC = id(31), L_CAKE = id(32), L_FREE = id(33), L_VOID = id(34), L_V_CAKE = id(35), L_C_CAKE = id(36)
  const OLM_R = id(41)
  const P_CASH1 = id(51), P_PP1 = id(52), P_CASH2 = id(53), P_PP2 = id(54)
  const S2 = '40000000-0000-0000-0000-000000000002'
  const lit = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`
  let rptCmdSeq = 0
  const runAt = (who, type, atIso, body) => `select run_command(${lit({
    id: `8d000000-0000-0000-0000-${String(++rptCmdSeq).padStart(12, '0')}`,
    type, store_id: s, device_id: devA, actor_id: U[who], created_at: atIso, ...body,
  })})`

  async function denied42501(name, who, q) {
    try {
      await as(who, q)
      fail++; console.log('  FAIL', name, '=> was allowed')
    } catch (e) {
      if (e.code === '42501') { pass++; console.log('  ok  ', name, '=>', e.message) }
      else { fail++; console.log('  FAIL', name, '=> wrong sqlstate', e.code, e.message) }
    }
  }

  // Dedicated menu + recipe + modifier_effect + stock item for deterministic 0013 calculations
  await ok('0013 setup stock item', 'owner', `insert into stock_items (id, store_id, name, unit, avg_cost) values ('${SI_R}','${s}','ผงเอสเปรสโซ่','g',1.0000)`)
  await ok('0013 setup menus', 'owner', `insert into menu_items (id, store_id, category_id, name, kind, base_price) values
      ('${M_SPEC}','${s}','${catCoffee}','เอสเปรสโซ่พิเศษ','made',60),
      ('${M_FREE}','${s}',null,'น้ำฟรี','made',0)`)
  await ok('0013 setup recipe', 'owner', `insert into recipes (id, store_id, menu_item_id, stock_item_id, qty) values ('${REC_R}','${s}','${M_SPEC}','${SI_R}',18)`)
  await ok('0013 setup modifier', 'owner', `insert into modifiers (id, store_id, group_id, name, price_delta) values ('${MOD_R}','${s}','${modGroupMilk}','ช็อตเพิ่ม',10)`)
  await ok('0013 setup modifier_effect', 'owner', `insert into modifier_effects (id, store_id, modifier_id, stock_item_id, qty) values ('${ME_R}','${s}','${MOD_R}','${SI_R}',5)`)

  // Shifts: SH1 opens at 2026-06-14T18:00:00Z = 2026-06-15 01:00:00+07 (Bangkok timezone crossover)
  // SH2 opens at clock_timestamp() (today) to test open shift without catching earlier fixture payments
  await ok('0013 setup closed shift SH1', 'cashier', `insert into cash_shifts (id, store_id, opened_by, opened_at, opening_cash, closed_by, closed_at, counted_cash) values
      ('${SH1}','${s}','${U.cashier}','2026-06-14T18:00:00Z',2000,'${U.owner}','2026-06-15T14:00:00Z',2115)`)
  await ok('0013 setup open shift SH2', 'owner', `insert into cash_shifts (id, store_id, opened_by, opened_at, opening_cash, closed_by, closed_at, counted_cash) values
      ('${SH2}','${s}','${U.owner}',clock_timestamp(),1000,null,null,null)`)
  const todayBkk = (await one(`select (clock_timestamp() at time zone 'Asia/Bangkok')::date::text as d`)).d

  // Orders + lines on 2026-06-15 Bangkok
  await ok('0013 setup orders', 'cashier', `insert into orders (id, store_id, device_id, bill_no, channel, status, discount_total, total, opened_by, shift_id, opened_at) values
      ('${O_PAID}','${s}','${devA}','RPT-0001','dine_in','open',0,0,'${U.server}','${SH1}','2026-06-15T03:00:00Z'),
      ('${O_VOID}','${s}','${devA}','RPT-0002','takeaway','open',0,0,'${U.cashier}','${SH1}','2026-06-15T04:30:00Z'),
      ('${O_CANC}','${s}','${devA}','RPT-0003','dine_in','open',0,0,'${U.cashier}','${SH1}','2026-06-15T06:30:00Z')`)
  await ok('0013 setup order_lines', 'cashier', `insert into order_lines (id, store_id, order_id, menu_item_id, qty, unit_price, status, sent_at, created_at) values
      ('${L_SPEC}','${s}','${O_PAID}','${M_SPEC}',2,70,'new',null,'2026-06-15T03:00:00Z'),
      ('${L_CAKE}','${s}','${O_PAID}','${cakeMenu}',1,85,'served','2026-06-15T03:05:00Z','2026-06-15T03:00:00Z'),
      ('${L_FREE}','${s}','${O_PAID}','${M_FREE}',1,0,'served','2026-06-15T03:05:00Z','2026-06-15T03:00:00Z'),
      ('${L_VOID}','${s}','${O_PAID}','${M_SPEC}',1,60,'preparing','2026-06-15T03:05:00Z','2026-06-15T03:00:00Z'),
      ('${L_V_CAKE}','${s}','${O_VOID}','${cakeMenu}',1,100,'served','2026-06-15T04:35:00Z','2026-06-15T04:30:00Z'),
      ('${L_C_CAKE}','${s}','${O_CANC}','${cakeMenu}',1,85,'sent','2026-06-15T06:35:00Z','2026-06-15T06:30:00Z')`)
  await ok('0013 setup order_line_modifiers', 'cashier', `insert into order_line_modifiers (id, store_id, order_line_id, modifier_id, price_delta) values
      ('${OLM_R}','${s}','${L_SPEC}','${MOD_R}',10)`)
  await ok('0013 send L_SPEC to kitchen', 'cashier', `update order_lines set status='sent', sent_at='2026-06-15T03:05:00Z' where id='${L_SPEC}'`)

  await ok('0013 void_line preparing L_VOID', 'cashier', runAt('cashier', 'void_line', '2026-06-15T03:15:00Z', { order_id: O_PAID, order_line_id: L_VOID, reason: 'ทำหก' }))
  await ok('0013 set_discount 25 on O_PAID', 'cashier', runAt('cashier', 'set_discount', '2026-06-15T03:20:00Z', { order_id: O_PAID, discount_total: 25, reason: 'ลูกค้าประจำ' }))
  await ok('0013 pay_bill O_PAID (cash 120 + promptpay 80)', 'cashier', runAt('cashier', 'pay_bill', '2026-06-15T04:00:00Z', {
    order_id: O_PAID, expected_total: 200,
    payments: [{ id: P_CASH1, method: 'cash', amount: 120, tendered: 200 }, { id: P_PP1, method: 'promptpay', amount: 80, promptpay_ref: 'PP-101' }],
  }))
  await ok('0013 pay_bill O_VOID (cash 50 + promptpay 50)', 'cashier', runAt('cashier', 'pay_bill', '2026-06-15T05:00:00Z', {
    order_id: O_VOID, expected_total: 100,
    payments: [{ id: P_CASH2, method: 'cash', amount: 50, tendered: 50 }, { id: P_PP2, method: 'promptpay', amount: 50, promptpay_ref: 'PP-102' }],
  }))
  await ok('0013 void_bill O_VOID by owner', 'owner', runAt('owner', 'void_bill', '2026-06-15T06:00:00Z', {
    order_id: O_VOID, reason: 'กดบิลผิด', promptpay_refund_method: 'promptpay',
  }))
  await ok('0013 cancel_bill O_CANC by cashier', 'cashier', runAt('cashier', 'cancel_bill', '2026-06-15T07:00:00Z', {
    order_id: O_CANC, reason: 'ลูกค้ากลับ',
  }))

  // Stock movements + non-report shift_close audit_log on 2026-06-15
  await ok('0013 stock movements', 'cashier', `insert into stock_movements (store_id, stock_item_id, type, qty, unit_cost, reason, created_by, created_at) values
      ('${s}','${SI_R}','purchase',100,1.0000,'ซื้อเข้า','${U.cashier}','2026-06-15T02:00:00Z'),
      ('${s}','${SI_R}','waste',-5,1.0000,'หก','${U.cashier}','2026-06-15T08:00:00Z'),
      ('${s}','${SI_R}','stocktake',-3,null,'นับปิดร้าน','${U.cashier}','2026-06-15T12:00:00Z')`)
  await ok('0013 shift_close audit_log', 'owner', `insert into audit_log (store_id, action, ref_table, ref_id, amount, reason, actor_id, created_at) values
      ('${s}','shift_close','cash_shifts','${SH1}',-5,'ปิดกะ','${U.owner}','2026-06-15T14:00:00Z')`)

  // Another store's bill on the same day must never leak into store s reports
  await db.exec(`
    insert into orders (id, store_id, bill_no, channel, status, total, opened_at)
      values ('${O_OTHER}','${S2}','OTHER-1','dine_in','open',999,'2026-06-15T04:00:00Z');
    insert into payments (store_id, order_id, method, amount, kind, created_at)
      values ('${S2}','${O_OTHER}','promptpay',999,'payment','2026-06-15T04:10:00Z');
    update orders set status = 'paid', closed_at = '2026-06-15T04:10:00Z' where id = '${O_OTHER}';
  `)

  // Verify exact figures across all 6 RPCs as owner
  await eq('0013 report_sales_summary exact figures (excludes cancelled, nets void refunds)', 'owner',
    `select sale_date || '/' || bill_count || '/' || gross_sales || '/' || discount_total || '/' || net_sales || '/' || cash_net || '/' || promptpay_net || '/' || void_refund_total
     from report_sales_summary('2026-06-15', '2026-06-15')`,
    '2026-06-15/1/325.00/25.00/200.00/120.00/80.00/100.00')

  await eq('0013 report_promptpay_ledger newest-first with refunds & confirmed_by names', 'owner',
    `select string_agg(bill_no || ':' || order_status || ':' || amount || ':' || coalesce(promptpay_ref, '-') || ':' || is_refund || ':' || received_by_name, ' | ' order by paid_at desc)
     from report_promptpay_ledger('2026-06-15', '2026-06-15')`,
    'RPT-0002:voided:-50.00:-:true:เจ้าของ | RPT-0002:voided:50.00:PP-102:false:แคชเชียร์ | RPT-0001:paid:80.00:PP-101:false:แคชเชียร์')

  await eq('0013 report_shift_summary owner sees SH2 (open) + SH1 (Bangkok crossover + cash diff)', 'owner',
    `select string_agg(shift_id::text || ':' || opened_by_name || ':' || coalesce(closed_by_name, 'OPEN') || ':' || opening_cash || ':' || cash_sales || ':' || cash_refunds || ':' || promptpay_net || ':' || expected_cash || ':' || coalesce(counted_cash::text, '-') || ':' || coalesce(cash_diff::text, '-') || ':' || bill_count, ' | ' order by opened_at desc)
     from report_shift_summary('2026-06-15', '${todayBkk}') where shift_id in ('${SH1}','${SH2}')`,
    `${SH2}:เจ้าของ:OPEN:1000.00:0.00:0.00:0.00:1000.00:-:-:0 | ${SH1}:แคชเชียร์:เจ้าของ:2000.00:170.00:50.00:80.00:2120.00:2115.00:-5.00:1`)

  await eq('0013 report_menu_profit made+modifier, retail, 0-revenue guard', 'owner',
    `select string_agg(menu_name || ':' || category_name || ':' || qty_sold || ':' || revenue || ':' || est_cost || ':' || gross_profit || ':' || margin_pct, ' | ' order by revenue desc, qty_sold desc, menu_name asc)
     from report_menu_profit('2026-06-15', '2026-06-15')`,
    'เอสเปรสโซ่พิเศษ:กาแฟ:2:140.00:46.00:94.00:67.1 | ชีสเค้ก:เบเกอรี่:1:85.00:35.00:50.00:58.8 | น้ำฟรี:ไม่มีหมวดหมู่:1:0.00:0.00:0.00:0.0')

  await eq('0013 report_stock_valuation current qty, waste & stocktake in range', 'owner',
    `select current_qty || '/' || avg_cost || '/' || stock_value || '/' || waste_qty || '/' || waste_value || '/' || stocktake_diff_qty || '/' || stocktake_diff_value
     from report_stock_valuation('2026-06-15', '2026-06-15') where stock_item_id = '${SI_R}'`,
    '92.000/1.0000/92.00/5.000/5.00/-3.000/-3.00')

  await eq('0013 report_staff_audit filters void/cancel/discount newest-first (excludes shift_close)', 'owner',
    `select string_agg(action || ':' || actor_name || ':' || coalesce(amount::text, '-') || ':' || reason, ' | ' order by created_at desc)
     from report_staff_audit('2026-06-15', '2026-06-15')`,
    'cancel_bill:แคชเชียร์:85.00:ลูกค้ากลับ | void_bill:เจ้าของ:100.00:กดบิลผิด | discount:แคชเชียร์:25.00:ลูกค้าประจำ | void_line:แคชเชียร์:60.00:ทำหก')

  // Role guards: cashier allowed ONLY on report_shift_summary, denied 42501 on all 5 others
  await eq('0013 cashier CAN call report_shift_summary', 'cashier',
    `select count(*)::int from report_shift_summary('2026-06-15', '${todayBkk}') where shift_id in ('${SH1}','${SH2}')`, 2)
  await denied42501('0013 cashier denied (42501) on report_sales_summary', 'cashier', `select * from report_sales_summary('2026-06-15', '2026-06-15')`)
  await denied42501('0013 cashier denied (42501) on report_promptpay_ledger', 'cashier', `select * from report_promptpay_ledger('2026-06-15', '2026-06-15')`)
  await denied42501('0013 cashier denied (42501) on report_menu_profit', 'cashier', `select * from report_menu_profit('2026-06-15', '2026-06-15')`)
  await denied42501('0013 cashier denied (42501) on report_stock_valuation', 'cashier', `select * from report_stock_valuation('2026-06-15', '2026-06-15')`)
  await denied42501('0013 cashier denied (42501) on report_staff_audit', 'cashier', `select * from report_staff_audit('2026-06-15', '2026-06-15')`)

  // server denied 42501 on ALL 6 RPCs
  for (const fn of [
    `report_sales_summary('2026-06-15', '2026-06-15')`,
    `report_promptpay_ledger('2026-06-15', '2026-06-15')`,
    `report_shift_summary('2026-06-15', '2026-06-16')`,
    `report_menu_profit('2026-06-15', '2026-06-15')`,
    `report_stock_valuation('2026-06-15', '2026-06-15')`,
    `report_staff_audit('2026-06-15', '2026-06-15')`,
  ]) {
    await denied42501(`0013 server denied (42501) on ${fn.split('(')[0]}`, 'server', `select * from ${fn}`)
  }

  // Date range > 366 days guard (SQLSTATE 22023) on all 6 RPCs + 366-day boundary allowed
  async function refused22023(name, who, q) {
    try {
      await as(who, q)
      fail++; console.log('  FAIL', name, '=> was allowed')
    } catch (e) {
      if (e.code === '22023' && /366 days/.test(e.message)) { pass++; console.log('  ok  ', name, '=>', e.message) }
      else { fail++; console.log('  FAIL', name, '=> wrong sqlstate/msg', e.code, e.message) }
    }
  }
  for (const fn of [
    'report_sales_summary',
    'report_promptpay_ledger',
    'report_shift_summary',
    'report_menu_profit',
    'report_stock_valuation',
    'report_staff_audit',
  ]) {
    await refused22023(`0013 ${fn} rejects range > 366 days (22023)`, 'owner', `select * from ${fn}('2025-06-13', '2026-06-15')`)
  }
  await ok('0013 report_sales_summary allows exact 366-day range', 'owner', `select * from report_sales_summary('2024-01-01', '2025-01-01')`)

  // TS/SQL formula parity: compare SQL RPC outputs against reports.ts satang formulas over the same PGlite rows
  {
    const toSatang = (v) => Math.round(Number(v ?? 0) * 100)
    const toBkkDate = (iso) => new Date(Date.parse(iso) + 7 * 3600 * 1000).toISOString().slice(0, 10)
    const inDay = (iso) => toBkkDate(iso) === '2026-06-15'

    const rawOrders = (await db.query(`select id, status::text as status, discount_total, opened_at, closed_at, shift_id, deleted_at from orders where store_id = '${s}'`)).rows
    const rawPayments = (await db.query(`select id, order_id, method::text as method, kind, amount, created_at from payments where store_id = '${s}'`)).rows
    const rawShifts = (await db.query(`select id, opened_at, closed_at, opening_cash, counted_cash, deleted_at from cash_shifts where store_id = '${s}'`)).rows
    const rawLines = (await db.query(`select id, order_id, menu_item_id, variant_id, qty, unit_price, status::text as status, deleted_at from order_lines where store_id = '${s}'`)).rows
    const rawLineMods = (await db.query(`select order_line_id, modifier_id, deleted_at from order_line_modifiers where store_id = '${s}'`)).rows
    const rawMenus = (await db.query(`select id, name, kind::text as kind, retail_stock_item_id from menu_items where store_id = '${s}'`)).rows
    const rawRecipes = (await db.query(`select menu_item_id, variant_id, stock_item_id, qty, deleted_at from recipes where store_id = '${s}'`)).rows
    const rawModEff = (await db.query(`select modifier_id, stock_item_id, qty, deleted_at from modifier_effects where store_id = '${s}'`)).rows
    const rawStock = (await db.query(`select id, avg_cost from stock_items where store_id = '${s}'`)).rows

    // 1) Sales summary parity
    const scopedOrders = new Map()
    let jsBillCount = 0, jsDiscount = 0, jsPayTotal = 0, jsCashNet = 0, jsPpNet = 0, jsRefundTotal = 0
    for (const o of rawOrders) {
      if (o.deleted_at || (o.status !== 'paid' && o.status !== 'voided')) continue
      scopedOrders.set(o.id, o)
      if (!inDay(o.closed_at ?? o.opened_at)) continue
      if (o.status === 'paid') jsBillCount += 1
      jsDiscount += toSatang(o.discount_total)
    }
    for (const p of rawPayments) {
      if (!scopedOrders.has(p.order_id) || !inDay(p.created_at)) continue
      const amt = toSatang(p.amount)
      if (p.kind === 'refund') jsRefundTotal += -amt
      else jsPayTotal += amt
      if (p.method === 'cash') jsCashNet += amt
      else if (p.method === 'promptpay') jsPpNet += amt
    }
    const sqlSales = (await as('owner', `select * from report_sales_summary('2026-06-15', '2026-06-15')`)).rows[0]
    const salesMatch = Number(sqlSales.bill_count) === jsBillCount
      && toSatang(sqlSales.gross_sales) === jsPayTotal + jsDiscount
      && toSatang(sqlSales.discount_total) === jsDiscount
      && toSatang(sqlSales.net_sales) === jsCashNet + jsPpNet
      && toSatang(sqlSales.cash_net) === jsCashNet
      && toSatang(sqlSales.promptpay_net) === jsPpNet
      && toSatang(sqlSales.void_refund_total) === jsRefundTotal
    if (salesMatch) { pass++; console.log('  ok   0013 TS/SQL parity: report_sales_summary matches reports.ts satang formula') }
    else { fail++; console.log('  FAIL 0013 TS/SQL parity: report_sales_summary mismatch', sqlSales) }

    // 2) Shift summary parity (SH1)
    const sh1 = rawShifts.find((x) => x.id === SH1)
    const sh1Start = Date.parse(sh1.opened_at), sh1End = Date.parse(sh1.closed_at)
    const orderById = new Map(rawOrders.filter((o) => !o.deleted_at).map((o) => [o.id, o]))
    let shCashSales = 0, shCashRefunds = 0, shPpNet = 0
    const shPaidOrders = new Set(rawOrders.filter((o) => !o.deleted_at && o.status === 'paid' && o.shift_id === SH1).map((o) => o.id))
    for (const p of rawPayments) {
      const o = orderById.get(p.order_id)
      if (!o) continue
      const t = Date.parse(p.created_at)
      const inWin = t >= sh1Start && t <= sh1End
      const match = p.kind === 'refund' ? inWin : (o.shift_id === SH1 || (o.shift_id === null && inWin))
      if (!match) continue
      const amt = toSatang(p.amount)
      if (p.method === 'cash' && p.kind === 'payment') shCashSales += amt
      if (p.method === 'cash' && p.kind === 'refund') shCashRefunds += -amt
      if (p.method === 'promptpay') shPpNet += amt
      if (p.kind === 'payment' && o.status === 'paid') shPaidOrders.add(o.id)
    }
    const shExpected = toSatang(sh1.opening_cash) + shCashSales - shCashRefunds
    const shDiff = toSatang(sh1.counted_cash) - shExpected
    const sqlShift = (await as('owner', `select * from report_shift_summary('2026-06-15', '2026-06-15') where shift_id = '${SH1}'`)).rows[0]
    const shiftMatch = toSatang(sqlShift.opening_cash) === toSatang(sh1.opening_cash)
      && toSatang(sqlShift.cash_sales) === shCashSales
      && toSatang(sqlShift.cash_refunds) === shCashRefunds
      && toSatang(sqlShift.promptpay_net) === shPpNet
      && toSatang(sqlShift.expected_cash) === shExpected
      && toSatang(sqlShift.counted_cash) === toSatang(sh1.counted_cash)
      && toSatang(sqlShift.cash_diff) === shDiff
      && Number(sqlShift.bill_count) === shPaidOrders.size
    if (shiftMatch) { pass++; console.log('  ok   0013 TS/SQL parity: report_shift_summary matches reports.ts satang formula') }
    else { fail++; console.log('  FAIL 0013 TS/SQL parity: report_shift_summary mismatch', sqlShift) }

    // 3) Menu profit parity
    const menuById = new Map(rawMenus.map((m) => [m.id, m]))
    const costByStock = new Map(rawStock.map((st) => [st.id, Math.round(Number(st.avg_cost) * 10000)])) // scaled 1e4
    const paidOrderIds = new Set(rawOrders.filter((o) => !o.deleted_at && o.status === 'paid' && inDay(o.closed_at ?? o.opened_at)).map((o) => o.id))
    const modsByLine = new Map()
    for (const lm of rawLineMods) {
      if (lm.deleted_at) continue
      const arr = modsByLine.get(lm.order_line_id) ?? []
      arr.push(lm.modifier_id)
      modsByLine.set(lm.order_line_id, arr)
    }
    const jsMenuAgg = new Map()
    for (const l of rawLines) {
      if (l.deleted_at || l.status === 'voided' || !paidOrderIds.has(l.order_id)) continue
      const mi = menuById.get(l.menu_item_id)
      if (!mi) continue
      const cur = jsMenuAgg.get(mi.id) ?? { qty: 0, rev: 0, costScaled: 0n }
      const q = Number(l.qty)
      cur.qty += q
      cur.rev += Math.round(q * Number(l.unit_price) * 100)
      const ing = new Map()
      if (mi.kind === 'retail' && mi.retail_stock_item_id) {
        ing.set(mi.retail_stock_item_id, (ing.get(mi.retail_stock_item_id) ?? 0) + q)
      } else if (mi.kind === 'made') {
        for (const r of rawRecipes) {
          if (r.deleted_at || r.menu_item_id !== mi.id) continue
          if (r.variant_id !== null && r.variant_id !== l.variant_id) continue
          ing.set(r.stock_item_id, (ing.get(r.stock_item_id) ?? 0) + q * Number(r.qty))
        }
        for (const modId of modsByLine.get(l.id) ?? []) {
          for (const me of rawModEff) {
            if (me.deleted_at || me.modifier_id !== modId) continue
            ing.set(me.stock_item_id, (ing.get(me.stock_item_id) ?? 0) + q * Number(me.qty))
          }
        }
      }
      for (const [sid, netQty] of ing) {
        if (netQty <= 0) continue
        const qty1e3 = BigInt(Math.round(netQty * 1000))
        const cost1e4 = BigInt(costByStock.get(sid) ?? 0)
        cur.costScaled += qty1e3 * cost1e4
      }
      jsMenuAgg.set(mi.id, cur)
    }
    const sqlMenus = (await as('owner', `select * from report_menu_profit('2026-06-15', '2026-06-15')`)).rows
    const menuMatch = sqlMenus.length === jsMenuAgg.size && sqlMenus.every((row) => {
      const js = jsMenuAgg.get(row.menu_item_id)
      if (!js) return false
      const estCost = Number((js.costScaled + 50_000n) / 100_000n)
      const gp = js.rev - estCost
      const margin = js.rev <= 0 ? 0 : Math.round((gp / js.rev) * 1000) / 10
      return Number(row.qty_sold) === js.qty
        && toSatang(row.revenue) === js.rev
        && toSatang(row.est_cost) === estCost
        && toSatang(row.gross_profit) === gp
        && Number(row.margin_pct) === margin
    })
    if (menuMatch) { pass++; console.log('  ok   0013 TS/SQL parity: report_menu_profit matches reports.ts satang formula') }
    else { fail++; console.log('  FAIL 0013 TS/SQL parity: report_menu_profit mismatch', sqlMenus) }
  }
}

console.log('anon')
await db.exec(`set role anon`)
for (const [n, q] of [['anon reads orders', 'select * from orders'], ['anon reads stores', 'select kds_config, expiry_alert_days from stores'], ['anon reads print_jobs', 'select * from print_jobs'], ['anon reads profiles username', 'select username from profiles'], ['anon calls current_store_id', 'select current_store_id()'], ['anon calls bootstrap_store', `select bootstrap_store('x','y')`], ['anon calls create_staff_profile_from_auth', 'select create_staff_profile_from_auth()'], ['anon calls staff_profile_trigger_ready', 'select staff_profile_trigger_ready()'], ['anon calls update_avg_cost_on_purchase', 'select update_avg_cost_on_purchase()'], ['anon calls report_sales_summary', `select * from report_sales_summary('2026-06-15','2026-06-15')`], ['anon calls report_promptpay_ledger', `select * from report_promptpay_ledger('2026-06-15','2026-06-15')`], ['anon calls report_shift_summary', `select * from report_shift_summary('2026-06-15','2026-06-15')`], ['anon calls report_menu_profit', `select * from report_menu_profit('2026-06-15','2026-06-15')`], ['anon calls report_stock_valuation', `select * from report_stock_valuation('2026-06-15','2026-06-15')`], ['anon calls report_staff_audit', `select * from report_staff_audit('2026-06-15','2026-06-15')`]]) {
  try { await db.query(q); fail++; console.log('  FAIL', n, '=> was allowed') } catch (e) { pass++; console.log('  ok  ', n, '=>', e.message) }
}
await db.exec(`reset role`)

// A rollback file that refuses ends inside its own begin; roll that back before going on
async function refusedFile(name, file, re) {
  try { await db.exec(sql(file)); fail++; console.log('  FAIL', name, '=> ran') }
  catch (e) {
    await db.exec('rollback')
    if (re.test(e.message)) { pass++; console.log('  ok  ', name, '=>', e.message) } else { fail++; console.log('  FAIL', name, '=> wrong error:', e.message) }
  }
}
console.log('rollbacks: 0013, 0012, 0011, 0010, 0009, then 0008, then 0007, then 0006, then 0005')
try { await db.exec(sql('docs/rollback/0013_reports.down.sql')); pass++; console.log('  ok   0013 rollback runs') }
catch (e) { fail++; console.log('  FAIL 0013 rollback runs =>', e.message) }
await eq('0013 all 6 report RPCs gone', null,
  `select (to_regprocedure('public.report_sales_summary(date,date)') is null
    and to_regprocedure('public.report_promptpay_ledger(date,date)') is null
    and to_regprocedure('public.report_shift_summary(date,date)') is null
    and to_regprocedure('public.report_menu_profit(date,date)') is null
    and to_regprocedure('public.report_stock_valuation(date,date)') is null
    and to_regprocedure('public.report_staff_audit(date,date)') is null)::text`, 'true')
try { await db.exec(sql('docs/rollback/0012_stock_ops.down.sql')); pass++; console.log('  ok   0012 rollback runs') }
catch (e) { fail++; console.log('  FAIL 0012 rollback runs =>', e.message) }
await eq('0012 column, trigger, function, and constraints gone', null,
  `select (not exists (select 1 from information_schema.columns where table_name='stores' and column_name='expiry_alert_days')
    and not exists (select 1 from pg_constraint where conname in ('stores_expiry_alert_days_chk','stock_movements_unit_cost_chk'))
    and to_regprocedure('public.update_avg_cost_on_purchase()') is null
    and not exists (select 1 from pg_trigger where tgname = 'trg_stock_movements_avg_cost'))::text`, 'true')
await ok('stores still readable after 0012 rollback', 'server', `select id, name, kds_config from stores where id = '${s}'`)
await refusedFile('0011 rollback refuses while step 5 print_jobs exist', 'docs/rollback/0011_kds_stations.down.sql', /step 5 print_jobs exist/)
// Test only: clean step 5 print_jobs before verifying 0011 -> 0010 rollback
await db.exec(`delete from print_jobs where kind in ('bar_ticket', 'test')`)
await refusedFile('0011 rollback refuses while printing status print_jobs exist', 'docs/rollback/0011_kds_stations.down.sql', /step 5 print_jobs exist/)
await db.exec(`update print_jobs set status = 'printed' where status = 'printing'`)
try { await db.exec(sql('docs/rollback/0011_kds_stations.down.sql')); pass++; console.log('  ok   0011 rollback runs') }
catch (e) { fail++; console.log('  FAIL 0011 rollback runs =>', e.message) }
await eq('0011 columns, trigger, and index gone', null,
  `select (not exists (select 1 from information_schema.columns where table_name='categories' and column_name='station')
    and not exists (select 1 from information_schema.columns where table_name='stores' and column_name='kds_config')
    and not exists (select 1 from information_schema.columns where table_name='print_jobs' and column_name in ('station','error','printed_at'))
    and to_regclass('public.print_jobs_pending_idx') is null
    and to_regprocedure('public.print_jobs_guard()') is null
    and not exists (select 1 from pg_trigger where tgname = 'trg_print_jobs_guard'))::text`, 'true')
await refused('bar_ticket rejected after 0011 rollback', 'owner',
  `insert into print_jobs (store_id, kind, payload) values ('${s}','bar_ticket','{}'::jsonb)`, /print_jobs_kind_check/)
await refused('printing status rejected after 0011 rollback', 'owner',
  `insert into print_jobs (store_id, kind, payload, status) values ('${s}','kitchen_ticket','{}'::jsonb,'printing')`, /print_jobs_status_check/)
try { await db.exec(sql('docs/rollback/0010_staff_profile_trigger.down.sql')); pass++; console.log('  ok   0010 rollback runs') }
catch (e) { fail++; console.log('  FAIL 0010 rollback runs =>', e.message) }
await eq('0010 trigger and functions gone', null,
  `select (to_regprocedure('public.create_staff_profile_from_auth()') is null and to_regprocedure('public.staff_profile_trigger_ready()') is null and not exists (select 1 from pg_trigger where tgname = 'trg_auth_users_create_staff_profile'))::text`, 'true')
try { await db.exec(sql('docs/rollback/0009_staff_username.down.sql')); pass++; console.log('  ok   0009 rollback runs') }
catch (e) { fail++; console.log('  FAIL 0009 rollback runs =>', e.message) }
await eq('0009 columns gone', null,
  `select count(*)::int from information_schema.columns where table_name = 'profiles' and column_name in ('username','first_name','last_name')`, 0)
await eq('0009 index and constraint gone', null,
  `select (to_regclass('public.profiles_username_uq') is null and not exists (select 1 from pg_constraint where conname = 'profiles_username_chk'))::text`, 'true')
await ok('profiles existing columns still readable after 0009 rollback', 'server',
  `select user_id, store_id, display_name, role, active, created_at, updated_at, synced_at from profiles`)
await denied('pin_hash still hidden after 0009 rollback', 'server', `select pin_hash from profiles`)
await refusedFile('0008 rollback refuses while step 4 commands exist', 'docs/rollback/0008_order_commands.down.sql', /step 4 commands exist/)
// Test only: clear step 4 commands behind triggers' back, leaving void_bill commands intact to verify 0008->0007 step
await db.exec(`delete from commands where type in ('pay_bill','cancel_bill','void_line','set_discount')`)
try { await db.exec(sql('docs/rollback/0008_order_commands.down.sql')); pass++; console.log('  ok   0008 rollback runs') }
catch (e) { fail++; console.log('  FAIL 0008 rollback runs =>', e.message) }
await eq('0008 functions gone', null, `select (to_regprocedure('cmd_pay_bill(jsonb)') is null and to_regprocedure('cmd_cancel_bill(jsonb)') is null and to_regprocedure('cmd_void_line(jsonb)') is null and to_regprocedure('cmd_set_discount(jsonb)') is null)::text`, 'true')
await refused('pay_bill refused after 0008 rollback', 'owner',
  `select run_command('${JSON.stringify({ id: '88000000-0000-0000-0000-000000000999', type: 'pay_bill', store_id: s, actor_id: U.owner })}'::jsonb)`, /unknown_command/)
await refusedFile('0006 rollback refuses while 0007 is in place', 'docs/rollback/0006_closed_bill_lock_void.down.sql', /0007_commands\.down\.sql first/)
await refusedFile('0007 rollback refuses while commands exist', 'docs/rollback/0007_commands.down.sql', /commands exist/)
// Test only: clear the command rows behind the triggers' back, as the owner would after exporting them
await db.exec(`delete from commands`)
try { await db.exec(sql('docs/rollback/0007_commands.down.sql')); pass++; console.log('  ok   0007 rollback runs') }
catch (e) { fail++; console.log('  FAIL 0007 rollback runs =>', e.message) }
await eq('0007 table and functions gone', null, `select (to_regclass('public.commands') is null and to_regprocedure('run_command(jsonb)') is null)::text`, 'true')
await refusedFile('0006 rollback refuses while voided bills exist', 'docs/rollback/0006_closed_bill_lock_void.down.sql', /voided bills or refunds exist/)
await db.exec(`set session_replication_role = replica;
  delete from voided_bills; delete from payments where kind = 'refund'; update orders set status = 'cancelled' where status::text = 'voided';
  set session_replication_role = origin;`)
try { await db.exec(sql('docs/rollback/0006_closed_bill_lock_void.down.sql')); pass++; console.log('  ok   rollback runs') }
catch (e) { fail++; console.log('  FAIL rollback runs =>', e.message) }
await eq('0006 table and payment columns gone', null, `select count(*)::int from information_schema.columns where (table_name = 'payments' and column_name in ('kind','refund_of')) or table_name = 'voided_bills'`, 0)
await ok('a paid bill can be renamed again after rollback', 'owner', `update orders set customer_name = 'หลังย้อน 0006' where bill_no = 'A-260101-0003'`)
await refused('r3-5: no bill can use the left-over enum value voided', 'owner', `update orders set status = 'voided' where bill_no = 'A-260101-0006'`, /orders_no_voided/)
await denied('payment amount must be positive again', 'cashier', `insert into payments (store_id, order_id, method, amount) values ('${s}','10000000-0000-0000-0000-000000000002','cash',-1)`)

console.log('0005 rollback (docs/rollback/0005_client_lww.down.sql, run last)')
try { await db.exec(sql('docs/rollback/0005_client_lww.down.sql')); pass++; console.log('  ok   rollback runs') }
catch (e) { fail++; console.log('  FAIL rollback runs =>', e.message) }
await eq('0005 columns gone', null, `select count(*)::int from information_schema.columns where table_name in ('orders','order_lines','audit_log') and column_name in ('updated_by','updated_device_id','base_updated_at','changed_cols','detail')`, 0)
await eq('0005 tables gone', null, `select count(*)::int from information_schema.tables where table_name in ('sync_conflicts','device_clocks')`, 0)
await ok('bill edit works after rollback', 'cashier', `update orders set customer_name = 'หลังย้อน', updated_at = '2020-01-01' where bill_no = 'A-260101-0002'`)
await eq('updated_at is server time again', null, `select updated_at > now() - interval '1 minute' from orders where bill_no = 'A-260101-0002'`, true)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
