import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import {
  createItalianOcrWorker,
  recognizeCanvas,
  type ItalianOcrWorker,
  type OcrProgress,
} from './ocrReader'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

export interface PdfTextResult {
  text: string
  pageCount: number
  ocrUsed: boolean
}

export interface PdfReadProgress {
  stage: 'extracting' | 'rendering' | 'ocr'
  pageNumber: number
  pageCount: number
  status: string
  progress: number
}

const MIN_DIGITAL_TEXT_LENGTH = 20
const OCR_RENDER_SCALE = 2

function getDigitalText(items: unknown[]): string {
  return items
    .map((item) => {
      if (typeof item !== 'object' || item === null || !('str' in item)) {
        return ''
      }

      const textItem = item as { str: string; hasEOL?: boolean }
      if (typeof textItem.str !== 'string') return ''
      return textItem.str + (textItem.hasEOL ? '\n' : ' ')
    })
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

/**
 * Estrae il testo digitale da un PDF e applica automaticamente l'OCR italiano
 * alle pagine che non contengono una quantità sufficiente di testo.
 */
export async function extractPdfText(
  file: Blob,
  onProgress?: (progress: PdfReadProgress) => void,
): Promise<PdfTextResult> {
  const data = new Uint8Array(await file.arrayBuffer())
  const loadingTask = pdfjsLib.getDocument({ data })

  let ocrWorker: ItalianOcrWorker | null = null
  let currentOcrPage = 0
  let currentPageCount = 0

  try {
    const pdf = await loadingTask.promise
    currentPageCount = pdf.numPages
    const pageTexts: string[] = []
    let ocrUsed = false

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      onProgress?.({
        stage: 'extracting',
        pageNumber,
        pageCount: pdf.numPages,
        status: `Analisi del testo nella pagina ${pageNumber}`,
        progress: pageNumber / pdf.numPages,
      })

      const page = await pdf.getPage(pageNumber)

      try {
        const content = await page.getTextContent()
        const digitalText = getDigitalText(content.items)
        const normalizedLength = digitalText.replace(/\s/g, '').length

        if (normalizedLength >= MIN_DIGITAL_TEXT_LENGTH) {
          pageTexts.push(digitalText)
          continue
        }

        // La pagina non contiene testo digitale sufficiente: la renderizziamo.
        onProgress?.({
          stage: 'rendering',
          pageNumber,
          pageCount: pdf.numPages,
          status: `Preparazione immagine della pagina ${pageNumber}`,
          progress: 0,
        })

        const viewport = page.getViewport({ scale: OCR_RENDER_SCALE })
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)

        try {
          // PDF.js 6 accetta direttamente il canvas e gestisce il contesto.
          await page.render({
            canvas,
            viewport,
          }).promise

          currentOcrPage = pageNumber

          if (!ocrWorker) {
            ocrWorker = await createItalianOcrWorker((progress: OcrProgress) => {
              onProgress?.({
                stage: 'ocr',
                pageNumber: currentOcrPage,
                pageCount: currentPageCount,
                status: progress.status,
                progress: progress.progress,
              })
            })
          }

          const recognizedText = await recognizeCanvas(ocrWorker, canvas)
          // Se l'OCR non trova testo, conserva l'eventuale testo digitale breve.
          pageTexts.push(recognizedText || digitalText)
          ocrUsed = true
        } finally {
          // Libera la memoria occupata dall'immagine della pagina.
          canvas.width = 0
          canvas.height = 0
        }
      } finally {
        page.cleanup()
      }
    }

    const text = pageTexts
      .map((pageText, index) => `--- Pagina ${index + 1} ---\n${pageText}`)
      .join('\n\n')
      .trim()

    return {
      text,
      pageCount: pdf.numPages,
      ocrUsed,
    }
  } finally {
    if (ocrWorker) {
      await ocrWorker.terminate()
    }

    await loadingTask.destroy()
  }
}
