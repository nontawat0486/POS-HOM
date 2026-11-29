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
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create schema extensions;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to authenticated, anon;
  grant usage on schema public to authenticated, anon;
  alter default privileges in schema public grant all on tables to anon, authenticated;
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

console.log('anon')
await db.exec(`set role anon`)
for (const [n, q] of [['anon reads orders', 'select * from orders'], ['anon calls current_store_id', 'select current_store_id()'], ['anon calls bootstrap_store', `select bootstrap_store('x','y')`]]) {
  try { await db.query(q); fail++; console.log('  FAIL', n, '=> was allowed') } catch (e) { pass++; console.log('  ok  ', n, '=>', e.message) }
}
await db.exec(`reset role`)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
