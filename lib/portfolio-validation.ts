import { z } from 'zod'

export const PORTFOLIO_STATUSES = ['draft', 'published'] as const
export const MAX_PORTFOLIO_IMAGE_SIZE = 5 * 1024 * 1024
export const ALLOWED_PORTFOLIO_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const

export const safeExternalUrl = z
  .string()
  .trim()
  .max(2048, 'Link must be 2048 characters or fewer')
  .url('Enter a valid URL')
  .refine(
    (value) => /^https?:\/\//i.test(value),
    'Only http:// and https:// links are allowed',
  )

export const portfolioProjectSchema = z.object({
  title: z
    .string()
    .trim()
    .min(2, 'Title must be at least 2 characters')
    .max(120, 'Title must be 120 characters or fewer'),
  description: z
    .string()
    .trim()
    .min(10, 'Description must be at least 10 characters')
    .max(5000, 'Description must be 5000 characters or fewer'),
  technologies: z
    .array(
      z
        .string()
        .trim()
        .min(1, 'Technology cannot be empty')
        .max(40, 'Technology must be 40 characters or fewer'),
    )
    .min(1, 'Add at least one technology')
    .max(12, 'Add no more than 12 technologies'),
  externalUrl: safeExternalUrl.optional().or(z.literal('')),
  repositoryUrl: safeExternalUrl.optional().or(z.literal('')),
  status: z.enum(PORTFOLIO_STATUSES),
})

export type PortfolioProjectInput = z.infer<typeof portfolioProjectSchema>

export interface PortfolioProject {
  id: number
  freelancerId: number
  title: string
  description: string
  technologies: string[]
  coverImageUrl: string | null
  externalUrl: string | null
  repositoryUrl: string | null
  status: (typeof PORTFOLIO_STATUSES)[number]
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export function validatePortfolioImage(file: File): string | null {
  if (!ALLOWED_PORTFOLIO_IMAGE_TYPES.includes(file.type as never)) {
    return 'Choose a JPEG, PNG, WebP, or GIF image'
  }
  if (file.size === 0) return 'The selected image is empty'
  if (file.size > MAX_PORTFOLIO_IMAGE_SIZE) {
    return 'Image must be 5 MB or smaller'
  }
  return null
}
