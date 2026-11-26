import { readFile } from 'node:fs/promises'

import { build } from '@test/helper'
import type { OpenAPIV3 } from 'openapi-types'
import { describe, expect, it } from 'vitest'

import { openapi } from '@/lib/openapi'

describe(openapi, () => {
  it('includes service paths', async () => {
    const app = await build()
    const document = app.swagger() as OpenAPIV3.Document

    expect(document.info).toStrictEqual({
      description: 'VRF Game API contract',
      title: 'VRF Game Service',
      version: '1.0.0',
    })
    expect(Object.keys(document.paths ?? {})).toStrictEqual(
      expect.arrayContaining([
        '/healthz',
        '/readyz',
        '/api/v1/games',
        '/api/v1/games/history',
        '/api/v1/games/statistics',
        '/api/v1/games/bets',
        '/api/v1/cases',
        '/api/v1/cases/{slug}',
        '/api/v1/cases/seeds/active',
        '/api/v1/cases/seeds/rotations',
        '/api/v1/openings',
        '/api/v1/openings/batches',
        '/api/v1/openings/{openingId}/verification',
        '/api/v1/games/dice/bets',
        '/api/v1/games/dice/bets/{betId}/verification',
        '/api/v1/games/dice/seeds/active',
        '/api/v1/games/dice/seeds/rotations',
        '/api/v1/games/crash/bets',
        '/api/v1/games/crash/bets/active',
        '/api/v1/games/crash/bets/{betId}/cashouts',
        '/api/v1/games/crash/rounds/current',
        '/api/v1/games/crash/rounds',
        '/api/v1/games/crash/rounds/{roundId}/verification',
        '/api/v1/games/hilo/bets',
        '/api/v1/games/hilo/bets/active',
        '/api/v1/games/hilo/bets/{betId}/cashouts',
        '/api/v1/games/hilo/bets/{betId}/guesses',
        '/api/v1/games/hilo/bets/{betId}/skips',
        '/api/v1/games/hilo/bets/{betId}/verification',
        '/api/v1/games/hilo/seeds/active',
        '/api/v1/games/hilo/seeds/rotations',
        '/api/v1/games/mines/bets',
        '/api/v1/games/mines/bets/active',
        '/api/v1/games/mines/bets/{betId}/cashouts',
        '/api/v1/games/mines/bets/{betId}/reveals',
        '/api/v1/games/mines/bets/{betId}/verification',
        '/api/v1/games/mines/seeds/active',
        '/api/v1/games/mines/seeds/rotations',
        '/api/v1/games/plinko/bets',
        '/api/v1/games/plinko/bets/{betId}/verification',
        '/api/v1/games/plinko/seeds/active',
        '/api/v1/games/plinko/seeds/rotations',
        '/api/v1/games/wheel/bets',
        '/api/v1/games/wheel/bets/{betId}/verification',
        '/api/v1/games/wheel/seeds/active',
        '/api/v1/games/wheel/seeds/rotations',
        '/api/v1/games/favorites',
        '/api/v1/games/recent',
        '/api/v1/games/{slug}',
        '/api/v1/games/favorites/{slug}',
        '/api/v1/games/{slug}/plays',
        '/api/v1/lobby',
        '/api/v1/uploads',
        '/api/v1/uploads/{uploadId}',
        '/api/v1/users/avatar',
        '/api/v1/users/password/rotations',
        '/api/v1/lobby/games',
        '/api/v1/lobby/raffles',
        '/api/v1/battles',
        '/api/v1/battles/settings',
        '/api/v1/battles/{battleId}',
        '/api/v1/battles/{battleId}/players/me',
        '/api/v1/battles/{battleId}/bots',
        '/api/v1/battles/{battleId}/bots/{seat}',
        '/api/v1/battles/{battleId}/verification',
        '/api/v1/promotions',
        '/api/v1/promotions/{promotionCode}/claims',
        '/api/v1/rankings',
        '/api/v1/rankings/position',
        '/api/v1/rankings/rewards',
        '/api/v1/risk/exclusions',
        '/api/v1/risk/exclusions/{exclusionId}',
        '/api/v1/risk/limits',
        '/api/v1/wallet/balances/{currency}',
        '/api/v1/wallet/balances',
        '/api/v1/wallet/transactions',
        '/api/v1/wallet/wagering',
        '/api/v1/wallet/fiat/options',
        '/api/v1/wallet/fiat/deposits',
        '/api/v1/wallet/fiat/deposits/{orderId}',
        '/api/v1/wallet/fiat/payouts',
        '/api/v1/wallet/fiat/payouts/{orderId}',
        '/api/v1/admin/users',
        '/api/v1/admin/users/{userId}',
        '/api/v1/admin/users/{userId}/wallets',
        '/api/v1/admin/users/{userId}/bets',
        '/api/v1/admin/users/{userId}/risk/events',
        '/api/v1/admin/users/{userId}/risk/exclusions',
        '/api/v1/admin/users/{userId}/wagering',
        '/api/v1/admin/users/{userId}/limits',
        '/api/v1/admin/dashboard',
        '/api/v1/admin/wallet/transactions',
        '/api/v1/admin/users/{userId}/wallets/{currency}/transactions',
        '/api/v1/admin/acquisition/channels',
        '/api/v1/admin/acquisition/reports/daily',
        '/api/v1/admin/acquisition/reports/cohorts',
        '/api/v1/admin/risk/events',
        '/api/v1/admin/risk/exclusions',
        '/api/v1/admin/risk/exposure',
        '/api/v1/admin/risk/exposure/snapshots',
        '/api/v1/admin/audit/events',
        '/api/v1/admin/payment/providers',
        '/api/v1/admin/crypto/routes',
        '/api/v1/admin/fiat/routes',
        '/api/v1/admin/crypto/deposits',
        '/api/v1/admin/fiat/orders',
        '/api/v1/admin/crypto/fees',
        '/api/v1/admin/payment/webhooks',
        '/api/v1/admin/games',
        '/api/v1/admin/games/providers',
        '/api/v1/admin/games/{gameId}',
        '/api/v1/admin/cases',
        '/api/v1/admin/cases/{caseId}',
        '/api/v1/admin/battles',
        '/api/v1/admin/battles/settings',
        '/api/v1/admin/battles/{battleId}/cancellations',
        '/api/v1/admin/raffles',
        '/api/v1/raffles/entries',
        '/api/v1/acquisition/touches',
      ]),
    )
  })

  it('documents the upload endpoint as multipart form data', async () => {
    const app = await build()
    const document = openapi(app)
    const operation = document.paths?.['/api/v1/uploads']?.post

    expect(operation?.requestBody).toStrictEqual({
      content: {
        'multipart/form-data': {
          schema: {
            additionalProperties: false,
            properties: {
              file: {
                description:
                  'Image file. Maximum size is 5 MiB. The server validates bytes and converts the image to WebP.',
                format: 'binary',
                type: 'string',
              },
            },
            required: ['file'],
            type: 'object',
          },
        },
      },
      required: true,
    })
  })

  it('does not expose unversioned business paths', async () => {
    const app = await build()
    const document = app.swagger() as OpenAPIV3.Document

    expect(document.paths).not.toHaveProperty('/api/lobby')
    expect(document.paths).not.toHaveProperty('/api/ranking')
    expect(document.paths).not.toHaveProperty('/api/wallet/balance')
  })

  it('keeps resource paths free of hyphens', async () => {
    const app = await build()
    const document = openapi(app)

    expect(
      Object.keys(document.paths ?? {}).filter((path) => path.includes('-')),
    ).toStrictEqual([])
  })

  it('omits documentation routes and exports failure schema', async () => {
    const app = await build()
    const document = app.swagger() as OpenAPIV3.Document

    expect(document.paths).not.toHaveProperty('/docs')
    expect(document.paths).not.toHaveProperty('/docs-json')
    expect(document.paths).toHaveProperty('/api/v1/lobby/cases')
    expect(document.components?.schemas).toHaveProperty('Failure')
  })

  it('matches the generated contract snapshot', async () => {
    const app = await build()
    const saved = JSON.parse(
      await readFile(new URL('../openapi.json', import.meta.url), 'utf-8'),
    )

    expect(openapi(app)).toStrictEqual(saved)
  })

  it('exports only reachable named components', async () => {
    const app = await build()
    const document = openapi(app)
    const names = Object.keys(document.components?.schemas ?? {})

    expect(names).toStrictEqual(
      expect.arrayContaining([
        'UserAvatar',
        'Failure',
        'FiatDeposit',
        'Upload',
        'FiatOptions',
        'FiatOrder',
        'FiatOrderList',
        'FiatPayout',
        'FiatRouteOption',
        'GameDetail',
        'GameList',
        'GameSummary',
        'DiceActiveSeed',
        'DiceBet',
        'DiceBetList',
        'DiceSeedRotation',
        'DiceVerification',
        'CrashBet',
        'CrashCancel',
        'CrashCashOut',
        'CrashHistory',
        'CrashPublicSnapshot',
        'CrashRecentRound',
        'CrashRoundBet',
        'CrashRoundSnapshot',
        'CrashRoundVerification',
        'HiloActiveSeed',
        'HiloCashOut',
        'HiloGame',
        'HiloGuess',
        'HiloHistory',
        'HiloSeedRotation',
        'HiloVerification',
        'MinesActiveSeed',
        'MinesCashOut',
        'MinesGame',
        'MinesHistory',
        'MinesReveal',
        'MinesSeedRotation',
        'MinesVerification',
        'PlinkoActiveSeed',
        'PlinkoBet',
        'PlinkoBetList',
        'PlinkoSeedRotation',
        'PlinkoVerification',
        'PromotionList',
        'NewUserDepositBonus',
        'NewUserCashback',
        'NewUserLeaderboardBonus',
        'ClaimDepositBonus',
        'ClaimWageringBonus',
        'PromotionReward',
        'PromotionDepositBonusPreset',
        'WageringBonusLadder',
        'WageringBonusTier',
        'GameHistoryItem',
        'GameHistoryList',
        'GameStatistics',
        'RecentBet',
        'RecentBets',
        'AcquisitionTouchResult',
        'AdminUser',
        'AdminUserList',
        'AdminUserWallet',
        'AdminUserWallets',
        'AdminUserBet',
        'AdminUserBets',
        'BattleSummary',
        'BattleSnapshot',
        'BattleList',
        'BattleSettings',
        'BattleVerification',
        'RankingBoard',
        'RankingEntry',
        'RankingReward',
        'RankingRewardList',
        'RiskExclusion',
        'RiskExclusionList',
        'RiskLimitList',
        'RiskLimits',
        'UserRiskLimits',
        'WheelActiveSeed',
        'WheelBet',
        'WheelBetList',
        'WheelSeedRotation',
        'WheelVerification',
        'WalletBalance',
        'WalletTransaction',
        'WalletWagering',
        'WalletTransactions',
        'LobbyResponse',
      ]),
    )
    expect(names.some((name) => name.endsWith('Input'))).toBeFalsy()
  })
})
