import { createWorker } from 'tesseract.js'

export interface OcrProgress {
  status: string
  progress: number
}

export type ItalianOcrWorker = Awaited<ReturnType<typeof createWorker>>

/**
 * Crea un worker OCR italiano usando esclusivamente risorse locali.
 * Il worker viene riutilizzato per tutte le pagine dello stesso PDF.
 */
export async function createItalianOcrWorker(
  onProgress?: (progress: OcrProgress) => void,
): Promise<ItalianOcrWorker> {
  const baseUrl = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`

  return createWorker('ita', 1, {
    workerPath: `${baseUrl}tesseract/worker/worker.min.js`,
    corePath: `${baseUrl}tesseract/core`,
    langPath: `${baseUrl}tesseract/lang`,
    workerBlobURL: false,
    gzip: true,
    cacheMethod: 'write',
    logger: (message) => {
      onProgress?.({
        status: message.status,
        progress:
          typeof message.progress === 'number' ? message.progress : 0,
      })
    },
  })
}

/** Riconosce il testo italiano da un canvas usando un worker già inizializzato. */
export async function recognizeCanvas(
  worker: ItalianOcrWorker,
  canvas: HTMLCanvasElement,
): Promise<string> {
  const result = await worker.recognize(canvas)
  return result.data.text.trim()
}
