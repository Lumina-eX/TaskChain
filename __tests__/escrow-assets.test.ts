import { describe, expect, it } from 'vitest'
import { StrKey } from '@stellar/stellar-sdk'
import {
  isValidContractAddress,
  validateAssetMetadata,
} from '@/lib/escrow/assets'
import { parseStellarAmount } from '@/lib/escrow/amount'
import { EscrowService } from '@/lib/escrow/service'

const contractAddress = StrKey.encodeContract(Buffer.alloc(32, 1))

describe('escrow asset validation', () => {
  it('accepts valid Soroban contract addresses', () => {
    expect(isValidContractAddress(contractAddress)).toBe(true)
  })

  it('rejects malformed contract addresses', () => {
    expect(isValidContractAddress('not-a-contract')).toBe(false)
  })

  it('rejects incorrect token decimals', () => {
    expect(() =>
      validateAssetMetadata({
        code: 'USDC',
        contractAddress,
        decimals: 6,
      })
    ).toThrow(/decimals/)
  })

  it('rejects unsupported asset metadata', () => {
    expect(() =>
      validateAssetMetadata({
        code: 'USDC!',
        contractAddress,
        decimals: 7,
      })
    ).toThrow(/code/)
  })

  it('uses exact seven-decimal Stellar amount units', () => {
    expect(parseStellarAmount('1.2300000')).toBe(BigInt(12_300_000))
    expect(parseStellarAmount('0.0000001')).toBe(BigInt(1))
  })

  it('rejects precision loss and i128 overflow', () => {
    expect(() => parseStellarAmount('1.00000001')).toThrow()
    expect(() =>
      parseStellarAmount('170141183460469231731687303715884105728')
    ).toThrow()
  })

  it('rejects unsupported assets before escrow creation', async () => {
    const service = new EscrowService(undefined, undefined, {
      resolve: async () => null,
      update: async () => undefined,
    })

    await expect(
      service.createEscrow({
        projectId: 'project-1',
        clientId: 'client-1',
        freelancerId: 'freelancer-1',
        clientWalletAddress: 'GCLIENT',
        freelancerWalletAddress: 'GFREELANCER',
        totalAmount: '100',
        currency: 'USDC',
        assetContractAddress: contractAddress,
      })
    ).rejects.toThrow(/not supported/)
  })
})
