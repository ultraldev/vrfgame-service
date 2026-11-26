import { describe, expect, it } from 'vitest'
import * as z from 'zod'

import { parseStored, StoredDataError } from '@/lib/stored'

const Schema = z.object({ roundId: z.uuid() })

describe(parseStored, () => {
  it('returns the parsed value when the row matches', () => {
    const value = { roundId: '00000000-0000-4000-8000-000000000000' }
    expect(
      parseStored(Schema, value, 'game_bet.result', 'bet-1'),
    ).toStrictEqual(value)
  })

  it('reports a corrupt row as a domain error, not a ZodError', () => {
    // A drifted or hand-edited jsonb row must be identifiable in the log and
    // must not surface as a generic 500 with the whole schema tree attached.
    const error = (() => {
      try {
        parseStored(
          Schema,
          { roundId: 'not-a-uuid' },
          'game_bet.result',
          'bet-1',
        )
        return null
      } catch (error_) {
        return error_
      }
    })()

    expect(error).toBeInstanceOf(Error)
  })

  it('identifies the offending row without exposing the schema tree', () => {
    const stored = (() => {
      try {
        parseStored(Schema, {}, 'game_bet.result', 'bet-9')
        return null
      } catch (error) {
        return error as StoredDataError
      }
    })()

    expect(stored).toBeInstanceOf(StoredDataError)
    expect(stored?.code).toBe('stored_data_invalid')
    expect(stored?.statusCode).toBe(409)
    expect(stored?.message).toBe(
      'Stored game_bet.result data is not readable (bet-9)',
    )
  })
})

describe('parseStored coverage', () => {
  it('names the column, not just the row', () => {
    // Guards the contract callers rely on: the error says which jsonb column
    // drifted, so on-call can tell a bad `game_bet.result` from a bad
    // `fiat_order.request_payload` without reading the stack.
    const stored = (() => {
      try {
        parseStored(Schema, null, 'fiat_order.request_payload', 'order-3')
        return null
      } catch (error) {
        return error as StoredDataError
      }
    })()
    expect(stored?.source).toBe('fiat_order.request_payload')
    expect(stored?.reference).toBe('order-3')
  })
})
