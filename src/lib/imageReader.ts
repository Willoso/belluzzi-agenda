import {
  createItalianOcrWorker,
  recognizeCanvas,
  type ItalianOcrWorker,
  type OcrProgress,
} from './ocrReader'
import type { PdfReadProgress, PdfTextResult } from './pdfReader'

const MAX_IMAGE_SIDE = 4600

interface DecodedImage {
  source: CanvasImageSource
  width: number
  height: number
  dispose: () => void
}

async function decodeImage(blob: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob)
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      dispose: () => bitmap.close(),
    }
  }

  const url = URL.createObjectURL(blob)
  const image = new Image()

  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('Il browser non riesce ad aprire questa immagine.'))
      image.src = url
    })

    if (!image.naturalWidth || !image.naturalHeight) {
      throw new Error('L’immagine non contiene dimensioni valide.')
    }

    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      dispose: () => URL.revokeObjectURL(url),
    }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

/**
 * Corregge le confusioni OCR più frequenti nelle sigle delle classi.
 * La correzione è volutamente limitata al blocco "classi:" dei destinatari:
 * non cambia numeri di circolare, date, orari, telefoni o altri dati.
 *
 * Esempi: 51 -> 5I, 21 -> 2I, 48 -> 4B, SA -> 5A, SH -> 5H.
 */
function normalizeImageClassLabels(text: string): string {
  const heading = /\bclassi\s*:/i.exec(text)
  if (!heading) return text

  const start = heading.index + heading[0].length
  const remaining = text.slice(start)

  const endMatch = /\n\s*(?=(?:ai|agli|alle|alla|all[’']|al)\s+(?:docenti|docente|referente|ufficio|commissione|dirigente|famiglie|genitori)\b|OGGETTO\s*:)/i.exec(remaining)

  const end = endMatch ? start + endMatch.index : Math.min(text.length, start + 1400)
  const block = text.slice(start, end)

  const correctedBlock = block
    // "1 1/N" -> "1I/N" (I letta come 1 con uno spazio in mezzo)
    .replace(/\b([1-5])\s+[1|]\s*(?=\/\s*[A-Z])/g, '$1I')
    // Seconda posizione numerica: 51, 21, 11/N -> 5I, 2I, 1I/N.
    .replace(/\b([1-5])1(?=\s*(?:\/|[,;.\n]|$))/g, '$1I')
    // Confusione tra B e 8: 48 -> 4B.
    .replace(/\b([1-5])8(?=\s*(?:\/|[,;.\n]|$))/g, '$1B')
    // Confusione tra 5 e S nella prima posizione: SA/SH -> 5A/5H.
    .replace(/\bS([A-Z])(?=\s*(?:\/|[,;.\n]|$))/g, '5$1')

  return text.slice(0, start) + correctedBlock + text.slice(end)
}

/**
 * Estrae il testo da screenshot e fotografie PNG/JPG/WEBP tramite lo stesso
 * OCR italiano usato dal lettore PDF. Il testo restituito entra poi nella
 * stessa pipeline di analisi delle circolari.
 */
export async function extractImageText(
  file: Blob,
  onProgress?: (progress: PdfReadProgress) => void,
): Promise<PdfTextResult> {
  const canvas = document.createElement('canvas')
  let decoded: DecodedImage | null = null
  let worker: ItalianOcrWorker | null = null

  try {
    onProgress?.({
      stage: 'rendering',
      pageNumber: 1,
      pageCount: 1,
      status: 'Apertura e preparazione dello screenshot…',
      progress: 0,
    })

    decoded = await decodeImage(file)

    const longestSide = Math.max(decoded.width, decoded.height)
    const scale = Math.min(1.7, MAX_IMAGE_SIDE / longestSide)
    canvas.width = Math.max(1, Math.round(decoded.width * scale))
    canvas.height = Math.max(1, Math.round(decoded.height * scale))

    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) {
      throw new Error('Non è stato possibile preparare l’immagine per il riconoscimento.')
    }

    // Uno sfondo bianco rende leggibili anche eventuali PNG con trasparenza.
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.drawImage(decoded.source, 0, 0, canvas.width, canvas.height)

    onProgress?.({
      stage: 'ocr',
      pageNumber: 1,
      pageCount: 1,
      status: 'Riconoscimento del testo italiano nello screenshot…',
      progress: 0,
    })

    worker = await createItalianOcrWorker((progress: OcrProgress) => {
      onProgress?.({
        stage: 'ocr',
        pageNumber: 1,
        pageCount: 1,
        status: progress.status,
        progress: progress.progress,
      })
    })

    const rawText = await recognizeCanvas(worker, canvas)
    const text = normalizeImageClassLabels(rawText)

    return {
      text,
      pageCount: 1,
      ocrUsed: true,
    }
  } finally {
    canvas.width = 0
    canvas.height = 0
    decoded?.dispose()
    if (worker) await worker.terminate()
  }
}
