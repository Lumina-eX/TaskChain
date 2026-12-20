import { StrKey } from '@stellar/stellar-sdk'
import { sql } from '@/lib/db'

export interface SupportedAsset {
  code: string
  contractAddress: string
  decimals: number
}

export interface AssetRegistry {
  resolve(networkPassphrase: string, code: string): Promise<SupportedAsset | null>
  update(input: {
    networkPassphrase: string
    code: string
    contractAddress: string
    decimals: number
    enabled: boolean
    actorUserId: string
    actorWallet: string
  }): Promise<void>
}

export class AssetConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AssetConfigurationError'
  }
}

export function isValidContractAddress(address: string): boolean {
  return typeof address === 'string' && StrKey.isValidContract(address)
}

export function validateAssetMetadata(asset: SupportedAsset): void {
  if (!/^[A-Z0-9]{1,12}$/.test(asset.code)) {
    throw new AssetConfigurationError('Asset code is invalid')
  }
  if (!isValidContractAddress(asset.contractAddress)) {
    throw new AssetConfigurationError('Asset contract address is malformed')
  }
  if (!Number.isInteger(asset.decimals) || asset.decimals < 0 || asset.decimals > 18) {
    throw new AssetConfigurationError('Asset decimals are invalid')
  }
  if (asset.decimals !== 7) {
    throw new AssetConfigurationError('Stellar token decimals must be 7')
  }
}

function parseEnvironmentAllowlist(networkPassphrase: string): SupportedAsset[] {
  const raw = process.env.STELLAR_ASSET_ALLOWLIST
  if (!raw) return []

  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return []
    const networks = parsed as Record<string, unknown>
    const configured = networks[networkPassphrase]
    if (!Array.isArray(configured)) return []

    return configured.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const candidate = entry as Partial<SupportedAsset>
      if (
        typeof candidate.code !== 'string' ||
        typeof candidate.contractAddress !== 'string' ||
        typeof candidate.decimals !== 'number'
      ) {
        return []
      }
      const asset = {
        code: candidate.code,
        contractAddress: candidate.contractAddress,
        decimals: candidate.decimals,
      }
      try {
        validateAssetMetadata(asset)
        return [asset]
      } catch {
        return []
      }
    })
  } catch {
    return []
  }
}

export class DatabaseAssetRegistry implements AssetRegistry {
  async resolve(networkPassphrase: string, code: string): Promise<SupportedAsset | null> {
    const result = await sql`
      SELECT code, contract_address, decimals
      FROM stellar_asset_allowlist
      WHERE network_passphrase = ${networkPassphrase}
        AND code = ${code}
        AND enabled = TRUE
      LIMIT 1
    `

    if (
      Array.isArray(result) &&
      result.length > 0 &&
      !Array.isArray(result[0])
    ) {
      const row = result[0]
      const asset = {
        code: String(row.code),
        contractAddress: String(row.contract_address),
        decimals: Number(row.decimals),
      }
      validateAssetMetadata(asset)
      return asset
    }

    const environmentAsset = parseEnvironmentAllowlist(networkPassphrase)
      .find((asset) => asset.code === code)
    return environmentAsset ?? null
  }

  async update(input: {
    networkPassphrase: string
    code: string
    contractAddress: string
    decimals: number
    enabled: boolean
    actorUserId: string
    actorWallet: string
  }): Promise<void> {
    const asset = {
      code: input.code,
      contractAddress: input.contractAddress,
      decimals: input.decimals,
    }
    validateAssetMetadata(asset)

    await sql`
      WITH updated AS (
        INSERT INTO stellar_asset_allowlist (
          network_passphrase, code, contract_address, decimals, enabled, updated_by
        )
        VALUES (
          ${input.networkPassphrase},
          ${input.code},
          ${input.contractAddress},
          ${input.decimals},
          ${input.enabled},
          ${input.actorUserId}
        )
        ON CONFLICT (network_passphrase, code)
        DO UPDATE SET
          contract_address = EXCLUDED.contract_address,
          decimals = EXCLUDED.decimals,
          enabled = EXCLUDED.enabled,
          updated_by = EXCLUDED.updated_by,
          updated_at = NOW()
        RETURNING code
      )
      INSERT INTO stellar_asset_allowlist_audit (
        network_passphrase, code, contract_address, decimals, enabled,
        actor_user_id, actor_wallet
      )
      SELECT
        ${input.networkPassphrase},
        ${input.code},
        ${input.contractAddress},
        ${input.decimals},
        ${input.enabled},
        ${input.actorUserId},
        ${input.actorWallet}
      FROM updated
    `
  }
}

export const assetRegistry = new DatabaseAssetRegistry()
