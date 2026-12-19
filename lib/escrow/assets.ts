import { StrKey } from '@stellar/stellar-sdk'

export interface SupportedAsset {
  networkPassphrase: string
  code: string
  contractAddress: string
  decimals: number
}

function parseConfiguredAssets(): SupportedAsset[] {
  const raw = process.env.SUPPORTED_ASSET_CONTRACTS
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as SupportedAsset[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    throw new Error('SUPPORTED_ASSET_CONTRACTS contains invalid JSON')
  }
}

export function validateEscrowAsset(
  code: string,
  contractAddress?: string
): SupportedAsset {
  const normalizedCode = code.trim().toUpperCase()
  const assets = parseConfiguredAssets()
  const network = process.env.STELLAR_NETWORK_PASSPHRASE ?? 'Test SDF Network ; September 2015'
  const asset = assets.find((item) =>
    item.networkPassphrase === network && item.code.toUpperCase() === normalizedCode
  )
  if (!asset) throw new Error(`Unsupported escrow asset: ${normalizedCode}`)
  if (!StrKey.isValidContract(asset.contractAddress)) {
    throw new Error(`Invalid contract address for supported asset: ${normalizedCode}`)
  }
  if (!Number.isInteger(asset.decimals) || asset.decimals < 0 || asset.decimals > 18) {
    throw new Error(`Invalid decimals for supported asset: ${normalizedCode}`)
  }
  if (contractAddress && contractAddress !== asset.contractAddress) {
    throw new Error(`Unexpected contract address for asset: ${normalizedCode}`)
  }
  return asset
}
