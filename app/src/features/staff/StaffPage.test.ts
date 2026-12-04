import { describe, expect, it } from 'vitest'
import { loginIdentifierToEmail } from '../../lib/username'
import { DEACTIVATE_STAFF_WARNING, formatStaffCreatedNotice, formatStaffDetails } from './StaffPage'

describe('StaffPage username display matches login input', () => {
  it('displays staff username without @ in the staff list and logs in directly when copied', () => {
    const details = formatStaffDetails({
      first_name: 'น้อย',
      last_name: 'สุขใจ',
      username: 'noi',
    })
    expect(details).toBe('น้อย สุขใจ · noi')
    expect(details).not.toContain('@')

    const displayedUsername = details.split(' · ')[1] ?? ''
    expect(displayedUsername).toBe('noi')
    expect(loginIdentifierToEmail(displayedUsername)).toBe('noi@homprippri.local')

    const usernameOnly = formatStaffDetails({ first_name: null, last_name: null, username: 'noi' })
    expect(usernameOnly).toBe('noi')
    expect(loginIdentifierToEmail(usernameOnly)).toBe('noi@homprippri.local')

    expect(formatStaffDetails({ first_name: 'สมชาย', last_name: 'ใจดี', username: null })).toBe('สมชาย ใจดี')
  })

  it('displays staff username without @ in the creation notice and logs in directly when copied', () => {
    const notice = formatStaffCreatedNotice({ display_name: 'น้อย', username: 'noi' })
    expect(notice).toContain('ชื่อผู้ใช้: noi')
    expect(notice).not.toContain('@noi')

    const displayedUsername = notice.match(/ชื่อผู้ใช้:\s*([^)]+)\)/)?.[1] ?? ''
    expect(displayedUsername).toBe('noi')
    expect(loginIdentifierToEmail(displayedUsername)).toBe('noi@homprippri.local')
  })

  it('shows a clear Thai warning before deactivating staff', () => {
    expect(DEACTIVATE_STAFF_WARNING).toBe(
      'ตรวจสอบให้แน่ใจว่าพนักงานคนนี้ส่งข้อมูลจากทุกเครื่องเรียบร้อยแล้วก่อนปิดการใช้งาน',
    )
  })
})
