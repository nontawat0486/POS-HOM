# สถาปัตยกรรม

```
แท็บเล็ต (PWA)
 ├─ UI (React)
 ├─ Dexie (IndexedDB)   ← แหล่งข้อมูลของ UI
 ├─ Outbox              ← คิวการเปลี่ยนแปลงรอส่ง
 └─ Service Worker      ← cache ตัวแอป
        │ sync
        ▼
Supabase: Postgres + Auth + RLS + Realtime
        │ Realtime (print_jobs)
        ▼
print-bridge (ในร้าน) → เครื่องพิมพ์ LAN 80mm (ESC/POS, TCP 9100)
```

## ซิงก์
**ขาขึ้น (push)**
- ทุกการเขียนทำใน Dexie transaction เดียวกับการเพิ่มแถวใน `outbox` `{seq, table, key, op, row, actor_id, created_at, tries, status, next_try_at, last_error, batch?, blocked_by?}` (`db/repo.ts`)
- เขียนหลายแถวพร้อมกันใช้ `writeBatch([...])` (`saveRows`): สำเร็จทั้งชุดหรือไม่บันทึกเลย ลำดับใน outbox ตามลำดับที่ส่งมา แถวในชุดเดียวกันมี `batch` เดียวกัน ใช้กับงานที่ต้องไปด้วยกัน เช่น ส่งเข้าครัว (`order_lines` + `stock_movements`)
- ส่งตามลำดับ `seq` (เลขรันในเครื่อง) อย่างเข้มงวด ไม่ข้ามคิว เพราะแถวหลังมักพึ่งแถวก่อน (payment ต้องมี order)
- `op` มี 3 แบบ ทุกแบบส่งซ้ำได้ปลอดภัย (idempotent):
  - `upsert`: ตารางทั่วไป เขียนทับตาม primary key
  - `insert`: ตาราง append-only ใช้ `on conflict do nothing` (ต้องการแค่สิทธิ์ insert)
  - `update`: `stores` และ `profiles` ที่ client ไม่มีสิทธิ์ insert ส่งเฉพาะคอลัมน์ที่แก้ ถ้าไม่มีแถวถูกแก้ถือว่าถูกปฏิเสธ (RLS ซ่อนแถวโดยไม่แจ้ง error)
- ผลการส่งแบ่ง 3 ประเภท (`db/supabaseRemote.ts` `classifyError`):
  - `network` (ต่อไม่ได้, 5xx, 429): หยุดทั้งรอบ ลองใหม่แบบ backoff 2 วินาที เพิ่มเท่าตัว สูงสุด 5 นาที
  - `auth` (session ของผู้ทำหมดอายุ): หยุดทั้งรอบ แถบสถานะแจ้งชื่อคนที่ต้อง login ใหม่
  - `rejected` (RLS, constraint, trigger): ย้ายไปสถานะ `failed` แจ้งผู้ใช้ที่หน้า "สถานะการส่งข้อมูล" แล้วส่งแถวถัดไป ห้ามทิ้งเงียบๆ แถวในเครื่องยังอยู่
  - แถวที่พึ่งแถวที่ถูกปฏิเสธจะถูกพักไว้โดยไม่ส่ง (สถานะ `failed`, `blocked_by` = seq ของแถวต้นเหตุ): แถวเดียวกันที่แก้ทีหลัง, แถวที่อ้างถึงแถวนั้นตาม `refs` ใน `db/tables.ts` (FK และคู่ `ref_table`/`ref_id`) ต่อเป็นทอด, และแถวที่เหลือใน `batch` เดียวกัน การพักยังมีผลข้ามรอบตราบที่แถวต้นเหตุยัง `failed` กด "ลองส่งใหม่" แถวต้นเหตุ แถวที่พักไว้จะกลับเข้าคิวด้วยตามลำดับเดิม

**ขาลง (pull)**
- ดึงแถวที่ `synced_at` ใหม่กว่า cursor ต่อตาราง `synced_at` ถูกตั้งโดย trigger ฝั่งเซิร์ฟเวอร์ทุกครั้งที่ insert/update ทุกตาราง (รวม append-only) ห้ามใช้ `created_at`/`updated_at` เป็น cursor เพราะเป็นเวลาจากเครื่อง แถวที่สร้างตอนออฟไลน์จะเก่ากว่า cursor ของเครื่องอื่น
- ทุกรอบให้ pull ย้อนหลัง cursor 30 วินาที (transaction ที่ commit ช้าอาจมี `synced_at` เก่ากว่า cursor) การเขียนลง Dexie เป็น upsert ตาม primary key จึงรับแถวซ้ำได้
- แถวที่ยังมีรายการค้างใน outbox จะไม่ถูกเขียนทับจาก pull (ของในเครื่องใหม่กว่า)
- cursor ถูกบันทึกหลังดึงครบทุกหน้าเท่านั้น
- ตอนนี้ pull ทุก 15 วินาที เมื่อกลับมาออนไลน์ และหลังเขียนทุกครั้ง ต้องมีผู้ใช้ปลดล็อกอยู่ (push ทำได้แม้เครื่องล็อก)
- Realtime ใช้เป็นตัวกระตุ้นให้ pull เร็วขึ้น ไม่ใช่แหล่งความจริง (ยังไม่ได้ต่อ ทำในสเต็ป 5)

**การลบ**
- client ลบแถวจริงไม่ได้ (สิทธิ์ `delete` ถูกถอน) ให้ตั้ง `deleted_at` แล้วซิงก์ตามปกติ UI กรองแถวที่ `deleted_at` ไม่เป็น null ออก
- `active = false` คือซ่อนจากหน้าขายแต่ยังใช้งานอยู่ `deleted_at` คือลบ

**ผู้ใช้กับ session**
- RLS ตัดสินจาก JWT ของผู้ส่ง พนักงานทุกคนจึงมีบัญชี Supabase Auth ของตัวเอง login บนเครื่องครั้งเดียว เครื่องเก็บ session แยกรายคน
- PIN ใช้ปลดล็อก session ของคนนั้นบนเครื่อง ไม่ใช่การสลับชื่อบน session ร่วม
- แถวใน outbox เก็บ `actor_id` sync engine ส่งแต่ละแถวด้วย session ของคนที่ทำ `audit_log.actor_id` จึงตรงกับ `auth.uid()`
- แต่ละคนมี Supabase client ของตัวเอง แยก `storageKey` เป็น `pos-auth-{user_id}` (`features/auth/clients.ts`)
- ผู้ใช้ที่ปลดล็อกอยู่เก็บในหน่วยความจำเท่านั้น เปิดแอปใหม่ต้องใส่ PIN ทุกครั้ง

**PIN**
- เซิร์ฟเวอร์เก็บ bcrypt ใน `profiles.pin_hash` (client อ่านไม่ได้) ผิด 5 ครั้งล็อก 5 นาที เปลี่ยน PIN ต้องใส่ PIN เดิม
- เครื่องเก็บสำเนา PBKDF2-SHA256 (100,000 รอบ + salt) ใน `local_users` เพื่อปลดล็อกตอนออฟไลน์ ตรวจสำเนาในเครื่องก่อน ถ้าไม่ตรงและออนไลน์อยู่จึงถามเซิร์ฟเวอร์
- ข้อจำกัดที่รับรู้: PIN 4 ถึง 6 หลักกันคนที่ดึง IndexedDB ออกจากแท็บเล็ตไม่ได้ และเมื่อเจ้าของรีเซ็ต PIN แท็บเล็ตเครื่องอื่นที่ออฟไลน์ยังปลดล็อกด้วย PIN เดิมได้จนกว่าจะออนไลน์และใส่ PIN ผิด
- เจ้าของลืม PIN ตัวเอง: รัน `update profiles set pin_hash = null where user_id = '...'` ที่ SQL editor แล้ว login ใหม่

**พนักงานใหม่**
- เจ้าของสร้างบัญชีที่ Supabase Dashboard แล้วผูกเข้าร้านด้วยอีเมลที่เมนู "พนักงาน" (`add_staff`) พนักงาน login บนแท็บเล็ตครั้งแรกด้วยรหัสผ่าน แล้วตั้ง PIN

**เครื่อง**
- แท็บเล็ตแต่ละเครื่องเลือกว่าเป็น device ไหนครั้งเดียว เก็บใน `meta` คีย์ `device` รหัสเครื่องคือ prefix เลขบิล ห้ามซ้ำกัน (ระบบกันได้แค่ตอนสร้าง ไม่ได้กันสองเครื่องเลือก device เดียวกัน)

**Conflict**
- ตาราง append-only (`stock_movements`, `payments`, `audit_log`, `voided_bills`): ไม่มี conflict
- ข้อมูลหลัก (เมนู สูตร ราคา): owner แก้ได้คนเดียว ใช้ last-write-wins ตาม `updated_at`
- `orders` / `order_lines`: last-write-wins ระดับแถว สถานะเดินหน้าได้อย่างเดียว (`open` → `paid`/`cancelled`, `paid` → `voided`) ใช้ได้กับบิลที่ยัง `open` เท่านั้น
- ตั้งแต่ `0006_closed_bill_lock_void.sql` (เจ้าของกำหนด 29 พ.ย. 2026, กฎทีละช่องใน `docs/BILL_LIFECYCLE.md`): **บิลที่ไม่ใช่ `open` (paid / cancelled / voided) แก้ไม่ได้ทุกช่อง** รวม `order_lines`, `order_line_modifiers` และการรับเงินของบิลนั้น trigger อ่านแถวบิลด้วย `for share` จึงไม่หลุดตอนสองเครื่องส่งพร้อมกัน
  - trigger `trg_*_0_lock` ทำงานก่อน `a_lww` จึงครอบกรณีแก้ทีหลังและแก้พร้อมกันด้วย แถวที่แก้บิลปิดแล้วถูก**ปฏิเสธ** (ไม่ใช่ข้าม) ไปอยู่แท็บ "ส่งไม่ผ่าน" ข้อความ `bill_locked: ...` (errcode 55000) หน้าจอแสดง "บิลนี้ชำระเงินแล้ว แก้ไม่ได้" / "บิลนี้ยกเลิกแล้ว แก้ไม่ได้" / "บิลนี้ Void แล้ว แก้ไม่ได้" ไม่ใช่ "ไม่มีสิทธิ์"
  - ส่งแถวเดิมซ้ำ (ข้อมูลไม่ต่าง) รับและไม่ทำอะไร
  - ไม่มีข้อยกเว้นของครัว (ก6) บนบิล open รายการที่ไม่ใช่ `new` เปลี่ยนได้แค่สถานะไปข้างหน้า (Q3) และไม่มีการลบบิล/รายการ (Q2)
  - ทางเดียวที่แก้บิล `paid` ได้คือ **Void** ผ่าน command `void_bill` (owner/cashier, ต้องมีเหตุผล) ดูหัวข้อ Void ด้านล่าง
  - SQL ย้อน: `docs/rollback/0007_commands.down.sql` ก่อน แล้ว `0006_closed_bill_lock_void.down.sql` แล้ว 0005 ไม่ยอมรันถ้ามีคำสั่ง บิล voided หรือแถวคืนเงิน
- ตั้งแต่ `0005_client_lww.sql` (เจ้าของเลือกทาง A + log, 29 พ.ย. 2026): **การแก้ทีหลังตามเวลาเครื่องชนะ** ไม่ใช่แถวที่ถึงเซิร์ฟเวอร์ทีหลัง
  - ทุกการเขียน `orders`/`order_lines` ผ่าน `saveRows` ใส่ `updated_at` (เวลาเครื่อง และใหม่กว่าเวอร์ชันที่เครื่องเห็นเสมอ), `base_updated_at`, `updated_by`, `updated_device_id`, `changed_cols` (`stampLww` ใน `db/repo.ts`)
  - trigger `lww_client_time` เชื่อเวลาเครื่อง แต่ตัดไม่ให้ล้ำเกิน 2 นาที แถวที่เก่ากว่าถูกข้าม (ถือว่าส่งสำเร็จ) ยกเว้นสถานะที่เดินหน้า (ชำระเงิน/ส่งครัวตอนออฟไลน์ไม่หาย) guard เดิมยังตรวจสิทธิ์ทุกครั้ง
  - การแก้ที่ใหม่กว่าแต่ทำโดยไม่เห็นเวอร์ชันล่าสุด (แก้พร้อมกัน) บนบิลที่ยัง `open`: `discount_total` และ `status` ที่เครื่องนั้นไม่ได้เปลี่ยน คงค่าบนเซิร์ฟเวอร์ (เจ้าของเลือกทาง A ข้อ 6) และสถานะไม่ถอยหลังเด็ดขาด (`closed_at`/`sent_at` ตามสถานะ) ช่องอื่นรวม `total` มาจากแถวที่ใหม่กว่า และถ้าทับค่าที่อีกเครื่องเปลี่ยนไว้ จะลง log (`total` ไม่อยู่ในรายการยกเว้นแล้ว)
  - แถวย้ายร้านไม่ได้ (`store_id` เปลี่ยน = ปฏิเสธ) เพื่อไม่ให้ log ไปลงร้านอื่น
  - pull ของตาราง lww ไม่เลื่อน cursor ผ่านแถวที่ข้ามไว้เพราะยังมีรายการค้างใน outbox รอบถัดไปจึงได้แถวที่เซิร์ฟเวอร์เก็บไว้ (กรณีเซิร์ฟเวอร์ข้ามการแก้ของเครื่องนี้)
  - SQL ย้อน 0005: `docs/rollback/0005_client_lww.down.sql` (รันมือ ไม่ใช่ migration ทดสอบใน `db-test.mjs`)
  - ทุกครั้งที่การแก้ของใครถูกแทนที่ (แถวเก่าถูกข้าม หรือแถวใหม่ทับการแก้ที่เครื่องนั้นยังไม่เห็น) บันทึกลง `sync_conflicts` เฉพาะคอลัมน์ใน `changed_cols` ที่ต่างกัน ซ้ำกันนับครั้งเดียว (unique key) owner เท่านั้นที่อ่านและทำเครื่องหมายตรวจได้ ห้าม insert/delete จาก client
  - นาฬิกาเครื่อง: ทุกรอบซิงก์เรียก `report_device_clock` เก็บส่วนต่างกับเวลาเซิร์ฟเวอร์ใน `device_clocks` แล้วคัดลอกลง log ตอนพบ หน้า "ตรวจข้อมูล" เตือนเมื่อต่างเกิน 5 นาที
  - หน้าจอ: owner เห็นป้าย 🔔 รอตรวจ และหน้า "ตรวจข้อมูล" (`features/review/`) ตามดีไซน์ `Shared/design/pos/2026-11-29-sync-conflicts/`
- ยอดรวมบิลคำนวณจาก lines เสมอ ไม่เชื่อค่าที่ซิงก์มา
- trigger ฝั่ง DB บังคับ (`0003_sync_guards.sql`, แก้ใน 0006): บิลที่ `paid`/`cancelled` เปลี่ยนสถานะไม่ได้ ยกเว้น `paid` → `voided`, ปิดบิล/ยกเลิก/แก้ส่วนลดต้องเป็น owner หรือ cashier, line ที่ส่งครัวแล้วกลับเป็น `new` ไม่ได้, line ที่ `voided` แล้วคืนไม่ได้, void line ที่ส่งครัวแล้วต้องเป็น owner หรือ cashier (line ที่ยัง `new` ใครก็ยกเลิกได้)
- แถวที่ trigger ปฏิเสธจะเข้าสถานะ `failed` ใน outbox ตามกฎขาขึ้น

## Void บิลที่ชำระแล้ว (0006 + 0007 command)
- ใครทำได้: owner และ cashier เท่านั้น ต้องมีเหตุผล
- เขียนผ่าน `voidBill(orderId, reason, promptpayRefund)` ใน `core.ts` → `voidPaidBill` → `queueCommand` (`db/repo.ts`) โดย `buildVoidCommand` (`lib/voidBill.ts`) สร้างคำสั่งเดียว `op: 'command'` ใน outbox
- sync engine ส่งด้วย `Remote.runCommand` → RPC `run_command` เซิร์ฟเวอร์ทำครบใน transaction เดียว: `audit_log`, `orders` เป็น `voided` (แตะแค่ status), คืนเงินทุกแถวที่เซิร์ฟเวอร์มี (รวมแถวที่เครื่องไม่เห็น), สำเนาใน `voided_bills`, แถว `commands` ไว้ตอบคำสั่งที่ส่งซ้ำ รายละเอียดทีละขั้นใน `docs/BILL_LIFECYCLE.md` หัวข้อ 5
- ทางแถวทำขั้นเหล่านี้ไม่ได้ trigger ยอมเฉพาะใน command (`in_command()`)
- บนเครื่อง: บิลเป็น `voided` และมีแถวคืนเงินทันที (ยอดเงินสดของกะถูกแม้ออฟไลน์) pull ไม่ทับจนกว่าจะส่ง ถ้าถูกปฏิเสธหรือถูกพัก ผลบนเครื่องถูกถอด (`undoCommand`)
- เงิน: `payments` ยัง append-only ห้ามแก้แถวเดิม ยอดสุทธิของบิล = `sum(amount)` = 0 เงินสดที่ควรมีตอนปิดกะ = เงินเปิดกะ + `sum(amount)` ของแถว `cash` ในกะ (`expectedCashSatang` ใน `lib/payments.ts`) แถวคืนเงินติดลบจึงหักจากกะที่คืนเงินจริง
- สต็อก: ไม่คืน (อาหารทำไปแล้ว ตามกฎข้อ 5)
- ยังไม่มีหน้าจอ: ปุ่ม Void และตรา VOID บนใบเสร็จทำในสเต็ป 4

## ตาราง (สรุป, รายละเอียดดู `supabase/migrations/0001_schema.sql`)
- ผู้ใช้: `stores`, `profiles`, `devices`
- เมนู: `categories`, `menu_items`, `item_variants`, `modifier_groups`, `modifiers`, `item_modifier_groups`, `promotions`
- สูตร: `recipes`, `modifier_effects`
- สต็อก: `stock_items`, `suppliers`, `purchases`, `purchase_lines`, `stocktakes`, `stocktake_lines`, `stock_movements`, view `stock_levels`
- ขาย: `dining_tables`, `orders`, `order_lines`, `order_line_modifiers`, `payments` (มี `kind`/`refund_of` ตั้งแต่ 0006), `voided_bills` (0006), `cash_shifts`
- ควบคุม: `audit_log`, `print_jobs`, `commands` (0007)
- ฟังก์ชัน: `current_store_id()`, `current_user_role()`, `bootstrap_store(store_name, display_name)`

## การตัดสต็อก
สำหรับ order line หนึ่งรายการ จำนวน `n`:
- `retail`: ตัด `retail_stock_item_id` จำนวน `n`
- `made`: รวม `recipes` ที่ `variant_id is null` กับของ variant ที่เลือก บวก `modifier_effects` ของ modifier ที่เลือก (ค่าติดลบได้ เช่น เปลี่ยนนม) แล้วคูณ `n`
- รวมยอดสุทธิต่อวัตถุดิบก่อน แล้วเขียน `stock_movements` ประเภท `sale` เฉพาะยอดที่ไม่เป็นศูนย์ ค่า `qty` ติดลบ `ref_table='order_lines'`
- void: ก่อนทำ → `sale_return` (บวกกลับ), หลังทำ → ไม่คืน และเขียน `audit_log` ว่าเป็นของเสีย ห้ามเพิ่ม movement `waste` ซ้ำ เพราะ `sale` ตัดไปแล้ว
- DB บังคับเครื่องหมาย: `purchase`/`sale_return` เป็นบวก, `sale`/`waste` เป็นลบ, `sale`/`sale_return` ต้องมี `ref_table='order_lines'` และ `ref_id`

## PromptPay QR (EMVCo, แบบมียอดเงิน)
| Tag | ค่า |
|---|---|
| 00 | `01` |
| 01 | `12` (ใช้ครั้งเดียว มียอดเงิน) |
| 29 | sub 00 = `A000000677010111`; sub 01 = เบอร์มือถือรูป `0066` + เบอร์ตัด 0 นำหน้า (13 หลัก) หรือ sub 02 = เลขบัตร 13 หลัก หรือ sub 03 = e-Wallet ID 15 หลัก |
| 53 | `764` (THB) |
| 54 | ยอดเงิน ทศนิยม 2 ตำแหน่ง เช่น `120.00` |
| 58 | `TH` |
| 63 | CRC16-CCITT (poly `0x1021`, init `0xFFFF`) ของทั้งสตริงรวม `6304` เป็น hex ตัวใหญ่ 4 หลัก |

แต่ละ field เข้ารหัสเป็น `tag(2) + length(2) + value` ก่อนใช้งานจริงให้สแกนทดสอบกับแอปธนาคารอย่างน้อย 2 เจ้าและตรวจชื่อผู้รับกับยอดเงิน

## ความปลอดภัย
- RLS เปิดทุกตาราง กรองด้วย `store_id = current_store_id()` สิทธิ์ `anon` ถูกถอนทั้งหมด
- `profiles.pin_hash` client อ่านไม่ได้ (column-level grant)
- client ใช้ publishable key เท่านั้น print-bridge ใช้บัญชีผู้ใช้เฉพาะ ไม่ใช้ service role key ถ้าเลี่ยงได้
