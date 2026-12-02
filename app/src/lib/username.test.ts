import { describe, expect, it } from 'vitest'
import {
  STAFF_EMAIL_DOMAIN,
  loginIdentifierToEmail,
  normalizeUsername,
  validateStaffPassword,
  validateUsername,
} from './username'

describe('username helpers', () => {
  it('normalizes whitespace and case', () => {
    expect(normalizeUsername('  SomChai.1  ')).toBe('somchai.1')
    expect(normalizeUsername('\tNOI_2\n')).toBe('noi_2')
  })

  it('accepts valid usernames matching the DB constraint', () => {
    for (const ok of ['abc', 'somchai', 'a12', 'a.b_c-1', '9user', 'a'.repeat(32)]) {
      expect(validateUsername(ok)).toBeNull()
    }
    expect(validateUsername('  SomChai  ')).toBeNull()
  })

  it('rejects invalid usernames with clear Thai errors', () => {
    for (const bad of [
      '',
      '   ',
      'ab',
      'a'.repeat(33),
      '.abc',
      '_abc',
      '-abc',
      'a..b',
      'abc.',
      'som chai',
      'som@chai',
      'สมชาย',
    ]) {
      expect(validateUsername(bad)).toBeTypeOf('string')
    }
  })

  it('validates staff password length 6 to 72', () => {
    expect(validateStaffPassword('123456')).toBeNull()
    expect(validateStaffPassword('a'.repeat(72))).toBeNull()
    expect(validateStaffPassword('')).toBeTypeOf('string')
    expect(validateStaffPassword('12345')).toBeTypeOf('string')
    expect(validateStaffPassword('a'.repeat(73))).toBeTypeOf('string')
  })

  it('converts username or email identifier for login', () => {
    expect(STAFF_EMAIL_DOMAIN).toBe('homprippri.local')
    expect(loginIdentifierToEmail('somchai')).toBe('somchai@homprippri.local')
    expect(loginIdentifierToEmail('  SomChai.01 ')).toBe('somchai.01@homprippri.local')
    expect(loginIdentifierToEmail('  owner@example.com  ')).toBe('owner@example.com')
    expect(loginIdentifierToEmail('   ')).toBe('')
  })
})
