import { useState } from 'react'
import { Icon } from '../../components/Icon'
import { bahtFull, bahtShort, parsePriceSatang } from '../menu/menu'
import type { DiningTable, OrderLine } from './ordersData'

const VOID_LINE_REASONS = ['ลูกค้าเปลี่ยนใจ', 'สั่งผิดเมนู', 'รอนาน'] as const
const CANCEL_BILL_REASONS = ['ลูกค้าขอยกเลิก', 'เปิดโต๊ะผิด', 'รอนานเกินไป'] as const
const DISCOUNT_REASONS = ['ลูกค้าประจำ', 'ส่วนลดพนักงาน', 'ชดเชยรายการล่าช้า'] as const

export function VoidLineDialog(props: {
  lineTitle: string
  line: OrderLine
  busy: boolean
  onCancel: () => void
  onConfirm: (reason: string) => void
}) {
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const isSentBeforeCook = props.line.status === 'sent'

  function submit() {
    const r = reason.trim()
    if (!r) {
      setErr('กรุณาระบุเหตุผลก่อนยืนยันยกเลิกรายการ')
      return
    }
    props.onConfirm(r)
  }

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && !props.busy && props.onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="ยกเลิกรายการ">
        <h2 className="ink-danger">
          <Icon name="alert" size={28} />
          ยกเลิกรายการที่ส่งครัวแล้ว
        </h2>
        <p style={{ fontWeight: 700 }}>{props.lineTitle}</p>

        {isSentBeforeCook ? (
          <div className="infobox">
            <Icon name="info" />
            <span>รายการนี้ยังไม่เริ่มทำ ระบบจะคืนสต็อกวัตถุดิบให้อัตโนมัติ</span>
          </div>
        ) : (
          <div className="warnbox">
            <Icon name="alert" />
            <span>ครัวเริ่มทำแล้ว ระบบจะไม่คืนสต็อก และจะบันทึกเป็นของเสีย</span>
          </div>
        )}

        <div>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            เหตุผลที่ยกเลิกรายการ <span className="ink-danger">*</span>
          </div>
          <div className="reason-chips">
            {VOID_LINE_REASONS.map((chip) => (
              <button
                key={chip}
                type="button"
                className={reason === chip ? 'reason-chip on' : 'reason-chip'}
                onClick={() => {
                  setReason(chip)
                  setErr(null)
                }}
              >
                {chip}
              </button>
            ))}
          </div>
          <div className="input">
            <input
              type="text"
              value={reason}
              placeholder="พิมพ์เหตุผลเพิ่มเติม"
              onChange={(e) => {
                setReason(e.target.value)
                setErr(null)
              }}
            />
          </div>
        </div>

        {err && (
          <p className="error" role="alert">
            <Icon name="alert" />
            {err}
          </p>
        )}

        <div className="dialog-foot">
          <button type="button" className="btn" disabled={props.busy} onClick={props.onCancel}>
            กลับไป
          </button>
          <button type="button" className="btn btn-danger" disabled={props.busy || !reason.trim()} onClick={submit}>
            <Icon name="trash" />
            ยืนยันยกเลิกรายการ
          </button>
        </div>
      </div>
    </div>
  )
}

export function DiscountDialog(props: {
  subtotalSatang: number
  currentDiscountSatang: number
  busy: boolean
  onCancel: () => void
  onConfirm: (discountSatang: number, reason: string) => void
}) {
  const [amountText, setAmountText] = useState(() =>
    props.currentDiscountSatang > 0 ? String(props.currentDiscountSatang / 100) : '',
  )
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)

  const parsedSatang = amountText.trim() === '' ? 0 : parsePriceSatang(amountText, false)
  const validAmount = parsedSatang !== null && parsedSatang <= props.subtotalSatang
  const newNetSatang = validAmount ? Math.max(0, props.subtotalSatang - parsedSatang) : props.subtotalSatang
  const needsReason = parsedSatang !== null && (parsedSatang > 0 || parsedSatang !== props.currentDiscountSatang)

  function applyPercent(pct: number) {
    const satang = Math.round((props.subtotalSatang * pct) / 100)
    setAmountText((satang / 100).toFixed(satang % 100 === 0 ? 0 : 2))
    setErr(null)
  }

  function submit() {
    if (parsedSatang === null || parsedSatang < 0) {
      setErr('กรุณาใส่จำนวนส่วนลดเป็นตัวเลข')
      return
    }
    if (parsedSatang > props.subtotalSatang) {
      setErr('ส่วนลดต้องไม่เกินยอดรวมรายการ')
      return
    }
    if (needsReason && !reason.trim()) {
      setErr('กรุณาระบุเหตุผลในการให้ส่วนลด')
      return
    }
    props.onConfirm(parsedSatang, reason.trim())
  }

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && !props.busy && props.onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="ส่วนลด">
        <h2>
          <Icon name="percent" size={26} />
          กำหนดส่วนลดบิล
        </h2>
        <p className="muted num">ยอดรวมรายการ {bahtFull(props.subtotalSatang)}</p>

        <div className="pills">
          <button type="button" className="pill" onClick={() => applyPercent(5)}>
            ลด 5%
          </button>
          <button type="button" className="pill" onClick={() => applyPercent(10)}>
            ลด 10%
          </button>
          <button
            type="button"
            className="pill"
            onClick={() => {
              setAmountText('20')
              setErr(null)
            }}
          >
            ลด ฿20
          </button>
          <button
            type="button"
            className="pill"
            onClick={() => {
              setAmountText('0')
              if (!reason.trim()) setReason('ยกเลิกส่วนลด')
              setErr(null)
            }}
          >
            ล้างส่วนลด
          </button>
        </div>

        <label className="field">
          <span>จำนวนส่วนลด (บาท)</span>
          <div className="input">
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              value={amountText}
              placeholder="0"
              onChange={(e) => {
                setAmountText(e.target.value)
                setErr(null)
              }}
            />
            <span className="unit-tag">บาท</span>
          </div>
        </label>

        <div>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            เหตุผลที่ให้ส่วนลด {needsReason && <span className="ink-danger">*</span>}
          </div>
          <div className="reason-chips">
            {DISCOUNT_REASONS.map((chip) => (
              <button
                key={chip}
                type="button"
                className={reason === chip ? 'reason-chip on' : 'reason-chip'}
                onClick={() => {
                  setReason(chip)
                  setErr(null)
                }}
              >
                {chip}
              </button>
            ))}
          </div>
          <div className="input">
            <input
              type="text"
              value={reason}
              placeholder="ระบุเหตุผล"
              onChange={(e) => {
                setReason(e.target.value)
                setErr(null)
              }}
            />
          </div>
        </div>

        <div className="sub-box">
          <div className="total-row">
            <strong>ยอดสุทธิหลังหักส่วนลด</strong>
            <strong className="total-money num">{bahtFull(newNetSatang)}</strong>
          </div>
        </div>

        {err && (
          <p className="error" role="alert">
            <Icon name="alert" />
            {err}
          </p>
        )}

        <div className="dialog-foot">
          <button type="button" className="btn" disabled={props.busy} onClick={props.onCancel}>
            ยกเลิก
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={props.busy || !validAmount || (needsReason && !reason.trim())}
            onClick={submit}
          >
            <Icon name="check" />
            บันทึกส่วนลด
          </button>
        </div>
      </div>
    </div>
  )
}

export function CancelBillDialog(props: {
  billNo: string
  hasPreparingPlus: boolean
  busy: boolean
  onCancel: () => void
  onConfirm: (reason: string) => void
}) {
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && !props.busy && props.onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="ยกเลิกบิล">
        <h2 className="ink-danger">
          <Icon name="alert" size={28} />
          ยืนยันยกเลิกบิล {props.billNo}
        </h2>
        <p>การยกเลิกบิลจะปิดบิลนี้ทันที และเก็บประวัติให้เจ้าของร้านตรวจสอบได้</p>
        {props.hasPreparingPlus && (
          <div className="warnbox">
            <Icon name="alert" />
            <span>มีรายการที่ครัวกำลังทำหรือทำเสร็จแล้ว ระบบจะไม่คืนสต็อกของรายการนั้นและจะบันทึกเป็นของเสีย</span>
          </div>
        )}

        <div>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            เหตุผลที่ยกเลิกบิล <span className="ink-danger">*</span>
          </div>
          <div className="reason-chips">
            {CANCEL_BILL_REASONS.map((chip) => (
              <button
                key={chip}
                type="button"
                className={reason === chip ? 'reason-chip on' : 'reason-chip'}
                onClick={() => {
                  setReason(chip)
                  setErr(null)
                }}
              >
                {chip}
              </button>
            ))}
          </div>
          <div className="input">
            <input
              type="text"
              value={reason}
              placeholder="พิมพ์เหตุผลในการยกเลิกบิล"
              onChange={(e) => {
                setReason(e.target.value)
                setErr(null)
              }}
            />
          </div>
        </div>

        {err && (
          <p className="error" role="alert">
            <Icon name="alert" />
            {err}
          </p>
        )}

        <div className="dialog-foot">
          <button type="button" className="btn" disabled={props.busy} onClick={props.onCancel}>
            ไม่ยกเลิก
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={props.busy || !reason.trim()}
            onClick={() => {
              if (!reason.trim()) {
                setErr('กรุณาระบุเหตุผล')
                return
              }
              props.onConfirm(reason.trim())
            }}
          >
            <Icon name="trash" />
            ยืนยันยกเลิกบิล
          </button>
        </div>
      </div>
    </div>
  )
}

export function MoveTableDialog(props: {
  vacantTables: readonly DiningTable[]
  busy: boolean
  onCancel: () => void
  onConfirm: (tableId: string) => void
}) {
  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && !props.busy && props.onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="ย้ายโต๊ะ">
        <h2>
          <Icon name="move" size={26} />
          เลือกโต๊ะปลายทางที่ว่าง
        </h2>
        {props.vacantTables.length === 0 ? (
          <p className="muted">ขณะนี้ไม่มีโต๊ะว่างให้ย้าย</p>
        ) : (
          <div className="choice-3">
            {props.vacantTables.map((t) => (
              <button
                key={t.id}
                type="button"
                className="opt"
                disabled={props.busy}
                onClick={() => props.onConfirm(t.id)}
              >
                {t.name}
              </button>
            ))}
          </div>
        )}
        <div className="dialog-foot">
          <button type="button" className="btn" disabled={props.busy} onClick={props.onCancel}>
            ยกเลิก
          </button>
        </div>
      </div>
    </div>
  )
}

export function PreorderDialog(props: {
  busy: boolean
  onCancel: () => void
  onConfirm: (customerName: string, pickupAtIso: string) => void
}) {
  const [name, setName] = useState('')
  const [time, setTime] = useState(() => {
    const d = new Date(Date.now() + 60 * 60_000)
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  })
  const [err, setErr] = useState<string | null>(null)

  function submit() {
    if (!name.trim()) {
      setErr('กรุณาใส่ชื่อลูกค้า')
      return
    }
    const match = /^(\d{2}):(\d{2})$/.exec(time)
    if (!match) {
      setErr('กรุณาเลือกเวลารับ')
      return
    }
    const d = new Date()
    d.setHours(Number(match[1]), Number(match[2]), 0, 0)
    props.onConfirm(name.trim(), d.toISOString())
  }

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && !props.busy && props.onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="สั่งล่วงหน้า">
        <h2>
          <Icon name="calendar" size={26} />
          เปิดบิลสั่งล่วงหน้า
        </h2>
        <label className="field">
          <span>ชื่อลูกค้า</span>
          <div className="input">
            <input type="text" value={name} placeholder="เช่น คุณมานะ" onChange={(e) => setName(e.target.value)} />
          </div>
        </label>
        <label className="field">
          <span>เวลารับอาหาร</span>
          <div className="input">
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </div>
        </label>
        {err && (
          <p className="error" role="alert">
            <Icon name="alert" />
            {err}
          </p>
        )}
        <div className="dialog-foot">
          <button type="button" className="btn" disabled={props.busy} onClick={props.onCancel}>
            ยกเลิก
          </button>
          <button type="button" className="btn btn-primary" disabled={props.busy} onClick={submit}>
            <Icon name="check" />
            เปิดบิลสั่งล่วงหน้า
          </button>
        </div>
      </div>
    </div>
  )
}

export function OpenShiftDialog(props: {
  busy: boolean
  onCancel: () => void
  onConfirm: (openingCashSatang: number) => void
}) {
  const [text, setText] = useState('2000')
  const [err, setErr] = useState<string | null>(null)
  const satang = parsePriceSatang(text, false)

  function submit() {
    if (satang === null || satang < 0) {
      setErr('กรุณาใส่ยอดเงินทอนตั้งต้น')
      return
    }
    props.onConfirm(satang)
  }

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && !props.busy && props.onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="เปิดกะการทำงาน">
        <h2>
          <Icon name="cash" size={26} />
          เปิดกะการทำงาน
        </h2>
        <div className="pills">
          {['1000', '2000', '3000'].map((v) => (
            <button
              key={v}
              type="button"
              className={text === v ? 'pill on' : 'pill'}
              onClick={() => {
                setText(v)
                setErr(null)
              }}
            >
              {bahtShort(Number(v) * 100)}
            </button>
          ))}
        </div>
        <label className="field">
          <span>เงินทอนตั้งต้นในลิ้นชัก (บาท)</span>
          <div className="input">
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setErr(null)
              }}
            />
            <span className="unit-tag">บาท</span>
          </div>
        </label>
        {err && (
          <p className="error" role="alert">
            <Icon name="alert" />
            {err}
          </p>
        )}
        <div className="dialog-foot">
          <button type="button" className="btn" disabled={props.busy} onClick={props.onCancel}>
            ยกเลิก
          </button>
          <button type="button" className="btn btn-primary" disabled={props.busy || satang === null} onClick={submit}>
            <Icon name="check" />
            ยืนยันเปิดกะ
          </button>
        </div>
      </div>
    </div>
  )
}

export function SendBeforePayDialog(props: {
  unsentCount: number
  busy: boolean
  onCancel: () => void
  onSendAndPay: () => void
}) {
  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && !props.busy && props.onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="ยังมีรายการยังไม่ส่งครัว">
        <h2>
          <Icon name="alert" size={28} />
          ยังมี {props.unsentCount} รายการที่ยังไม่ส่งครัว
        </h2>
        <p>ต้องการส่งรายการใหม่เข้าครัวก่อนรับชำระเงิน หรือกลับไปตรวจสอบรายการก่อน?</p>
        <div className="dialog-foot">
          <button type="button" className="btn" disabled={props.busy} onClick={props.onCancel}>
            กลับไปตรวจบิล
          </button>
          <button type="button" className="btn btn-primary" disabled={props.busy} onClick={props.onSendAndPay}>
            <Icon name="send" />
            ส่งเข้าครัวแล้วไปชำระเงิน
          </button>
        </div>
      </div>
    </div>
  )
}
