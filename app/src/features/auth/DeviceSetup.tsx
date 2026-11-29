import { useLiveQuery } from 'dexie-react-hooks'
import { useState, type FormEvent } from 'react'
import { Avatar, Logo } from '../../components/Brand'
import { Icon } from '../../components/Icon'
import { db, write } from '../../core'
import type { Device, LocalUser } from '../../db/schema'
import { useOnline, useSyncStatus } from '../../hooks'
import { uuidv7 } from '../../lib/uuid'
import { lock, setDevice } from './authService'

interface Props {
  user: LocalUser
  onDone: () => void
}

/**
 * One-time step per tablet: say which device this is. The device code is the prefix of every
 * bill number, so two tablets must never share one.
 */
export function DeviceSetup({ user, onDone }: Props) {
  const devices = useLiveQuery(
    async () => (await db.devices.orderBy('code').toArray()).filter((d) => !d.deleted_at),
    [],
  )
  const sync = useSyncStatus()
  const online = useOnline()
  const [confirming, setConfirming] = useState<Device | null>(null)
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)

  async function choose(d: Device) {
    await setDevice({ id: d.id, code: d.code, name: d.name })
    onDone()
  }

  async function create(e: FormEvent) {
    e.preventDefault()
    const c = code.trim().toUpperCase()
    if (!/^[A-Z]{1,2}$/.test(c)) return setError('รหัสเครื่องต้องเป็นตัวอักษรอังกฤษ 1 ถึง 2 ตัว เช่น A')
    if (devices?.some((d) => d.code === c)) return setError(`มีเครื่องรหัส ${c} อยู่แล้ว เลือกจากรายการด้านบน หรือใช้รหัสอื่น`)
    const now = new Date().toISOString()
    const device: Device = {
      id: uuidv7(),
      store_id: user.store_id,
      code: c,
      name: name.trim() || null,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    }
    await write('devices', { ...device })
    await choose(device)
  }

  if (confirming) {
    return (
      <div className="stack">
        <Logo width={140} />
        <div className="card t-center">
          <h1>เครื่องนี้คือ “{confirming.code}” ใช่ไหม</h1>
          <p className="muted">
            {confirming.name ?? 'ไม่มีชื่อ'}
            <br />
            เลขบิลจากเครื่องนี้จะขึ้นต้นด้วย {confirming.code}- ห้ามเลือกซ้ำกับแท็บเล็ตเครื่องอื่น
          </p>
          <button type="button" className="btn btn-primary" onClick={() => void choose(confirming)}>
            ใช่ เครื่องนี้คือ {confirming.code}
          </button>
          <button type="button" className="btn btn-link" onClick={() => setConfirming(null)}>
            ย้อนกลับ
          </button>
        </div>
      </div>
    )
  }

  const loading = devices === undefined || (devices.length === 0 && sync.lastSyncAt === null && online && !sync.problem)

  return (
    <div className="stack">
      <Logo width={140} />
      <div className="card wide">
        <h1 className="t-center">ตั้งค่าเครื่องนี้</h1>
        <p className="muted t-center">ทำครั้งเดียวต่อแท็บเล็ต เลือกว่าเครื่องนี้คือเครื่องไหน</p>

        {loading && <p className="muted t-center">กำลังโหลดข้อมูลร้าน…</p>}
        {!loading && devices && devices.length === 0 && (
          <p className="muted t-center">
            {online ? 'ยังไม่มีเครื่องในระบบ' : 'ออฟไลน์อยู่ ต้องต่ออินเทอร์เน็ตเพื่อโหลดรายการเครื่องครั้งแรก'}
          </p>
        )}

        <div className="user-grid">
          {devices?.map((d) => (
            <button key={d.id} type="button" className="user-tile" onClick={() => setConfirming(d)}>
              <Avatar name={d.code} />
              <span className="user-name">เครื่อง {d.code}</span>
              <span className="muted">{d.name ?? ' '}</span>
            </button>
          ))}
        </div>

        {user.role === 'owner' ? (
          <form className="form inline-form" onSubmit={(e) => void create(e)}>
            <h2>เพิ่มเครื่องใหม่</h2>
            <div className="form-pair">
              <label className="field">
                รหัสเครื่อง (A, B, C …)
                <span className="input">
                  <input value={code} maxLength={2} autoCapitalize="characters" onChange={(e) => setCode(e.target.value)} />
                </span>
              </label>
              <label className="field">
                ชื่อเครื่อง เช่น แท็บเล็ตแคชเชียร์
                <span className="input">
                  <input value={name} onChange={(e) => setName(e.target.value)} />
                </span>
              </label>
            </div>
            <p className="error" role="alert">
              {error ?? ' '}
            </p>
            <button className="btn btn-primary" disabled={!code.trim()}>
              <Icon name="tablet" />
              เพิ่มและใช้เป็นเครื่องนี้
            </button>
          </form>
        ) : (
          <p className="muted t-center">ถ้าไม่มีเครื่องนี้ในรายการ ให้เจ้าของร้านเข้ามาเพิ่ม</p>
        )}

        <button type="button" className="btn btn-link" onClick={lock}>
          สลับผู้ใช้
        </button>
      </div>
    </div>
  )
}
