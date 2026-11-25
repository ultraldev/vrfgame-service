import { createHash } from 'node:crypto'

import { fileTypeFromBuffer } from 'file-type'
import sharp from 'sharp'

import {
  badRequest,
  unprocessableEntity,
  unsupportedMediaType,
} from '@/lib/domain-errors'

import type { UploadPurpose } from './policy'
import { UPLOAD_POLICIES } from './policy'

const MAX_INPUT_PIXELS = 40_000_000
const MAX_ANIMATION_FRAMES = 200
const WEBP_EFFORT = 4
const WEBP_QUALITY = 86
const SVG_SCAN_BYTES = 64 * 1024

export interface ProcessedImage {
  body: Buffer
  checksumSha256: string
  contentType: 'image/webp'
  height: number
  size: number
  width: number
}

function svgSource(buffer: Buffer) {
  const head = buffer.subarray(0, SVG_SCAN_BYTES).toString('utf-8').trimStart()
  if (!head.startsWith('<svg') && !head.startsWith('<?xml')) {
    return
  }
  return /<svg[\s>]/iu.test(head) ? buffer.toString('utf-8') : undefined
}

function assertSafeSvg(source: string) {
  const unsafePatterns = [
    /<!doctype\b/iu,
    /<!entity\b/iu,
    /<script\b/iu,
    /<foreignObject\b/iu,
    /\son[a-z]+\s*=/iu,
    /@import\b/iu,
    /javascript:/iu,
    /(?:href|src)\s*=\s*["']\s*(?:https?:|\/\/|data:)/iu,
    /url\(\s*["']?\s*(?:https?:|\/\/|data:)/iu,
  ]
  if (unsafePatterns.some((pattern) => pattern.test(source))) {
    throw unprocessableEntity('SVG contains unsafe content')
  }
}

async function detectImage(
  buffer: Buffer,
  allowedInputTypes: ReadonlySet<string>,
) {
  if (svgSource(buffer) !== undefined) {
    if (!allowedInputTypes.has('image/svg+xml')) {
      throw unsupportedMediaType('This upload does not accept SVG')
    }
    return 'image/svg+xml'
  }
  const detected = await fileTypeFromBuffer(buffer)
  if (!detected || !allowedInputTypes.has(detected.mime)) {
    throw unsupportedMediaType('Unsupported image format')
  }
  return detected.mime
}

export async function processUploadImage(
  buffer: Buffer,
  purpose: UploadPurpose,
): Promise<ProcessedImage> {
  if (buffer.length === 0) {
    throw badRequest('Uploaded file is empty')
  }

  const policy = UPLOAD_POLICIES[purpose]
  const contentType = await detectImage(buffer, policy.allowedInputTypes)
  if (contentType === 'image/svg+xml') {
    const source = svgSource(buffer)
    if (source === undefined) {
      throw unsupportedMediaType('Invalid SVG image')
    }
    assertSafeSvg(source)
  }

  const source = sharp(buffer, {
    animated: true,
    limitInputPixels: MAX_INPUT_PIXELS,
  })

  let metadata: Awaited<ReturnType<typeof source.metadata>>
  try {
    metadata = await source.metadata()
  } catch {
    throw unprocessableEntity('Invalid image')
  }

  const pages = metadata.pages ?? 1
  const frameHeight = metadata.pageHeight ?? metadata.height
  if (
    !metadata.width ||
    !frameHeight ||
    pages > MAX_ANIMATION_FRAMES ||
    metadata.width * frameHeight * pages > MAX_INPUT_PIXELS
  ) {
    throw unprocessableEntity(
      'Image dimensions or animation frame count exceed the limit',
    )
  }

  try {
    const { data, info } = await source
      .rotate()
      .resize({
        fit: policy.fit,
        height: policy.maxDimension,
        width: policy.maxDimension,
        withoutEnlargement: policy.withoutEnlargement,
      })
      .webp({
        effort: WEBP_EFFORT,
        quality: WEBP_QUALITY,
      })
      .toBuffer({ resolveWithObject: true })

    return {
      body: data,
      checksumSha256: createHash('sha256').update(data).digest('hex'),
      contentType: 'image/webp',
      height: info.pageHeight ?? info.height,
      size: info.size,
      width: info.width,
    }
  } catch {
    throw unprocessableEntity('Image could not be processed')
  }
}
