import { openDB, type DBSchema } from 'idb'
import type { CircularAnalysis } from './circularAnalyzer'

export type DocumentAnalysisStatus = 'pending' | 'analyzed' | 'confirmed'

export interface StoredDocument {
  id: string
  name: string
  type: string
  size: number
  lastModified: number
  addedAt: number
  blob: Blob
  /** SHA-256 del contenuto, per impedire caricamenti duplicati. */
  contentHash?: string
  /** Testo estratto dal PDF; permette di non ripetere l'OCR. */
  extractedText?: string
  pageCount?: number
  ocrUsed?: boolean
  analysis?: CircularAnalysis
  analysisStatus?: DocumentAnalysisStatus
  analyzedAt?: number
  confirmedAt?: number
  analysisError?: string
}

interface BelluzziDatabase extends DBSchema {
  documents: {
    key: string
    value: StoredDocument
    indexes: {
      'by-addedAt': number
    }
  }
}

const DATABASE_NAME = 'belluzzi-agenda'
// Versione 2: aggiunge i campi per testo estratto, analisi e conferma.
// I documenti già presenti nella versione 1 vengono mantenuti.
const DATABASE_VERSION = 2

const databasePromise = openDB<BelluzziDatabase>(
  DATABASE_NAME,
  DATABASE_VERSION,
  {
    upgrade(database) {
      if (!database.objectStoreNames.contains('documents')) {
        const store = database.createObjectStore('documents', {
          keyPath: 'id',
        })
        store.createIndex('by-addedAt', 'addedAt')
      }
    },
  },
)

/** Calcola l'impronta SHA-256 del contenuto di un file. */
async function hashBlobSha256(blob: Blob): Promise<string> {
  const bytes = await blob.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Salva i documenti nuovi e ignora quelli già presenti con contenuto identico. */
export async function saveDocuments(files: File[]): Promise<StoredDocument[]> {
  // Prima calcola gli hash fuori dalla transazione IndexedDB: le operazioni
  // crittografiche asincrone potrebbero altrimenti lasciare inattiva la transazione.
  const incoming = await Promise.all(files.map(async (file) => ({
    file,
    contentHash: await hashBlobSha256(file),
  })))

  const existingDocuments = await getDocuments()
  const knownHashes = new Set<string>()

  // Retrocompatibilità: calcola e salva l'hash anche per i PDF già archiviati.
  for (const existing of existingDocuments) {
    const contentHash = existing.contentHash ?? await hashBlobSha256(existing.blob)
    knownHashes.add(contentHash)
    if (existing.contentHash !== contentHash) {
      await updateDocument(existing.id, { contentHash })
    }
  }

  const database = await databasePromise
  const transaction = database.transaction('documents', 'readwrite')
  const savedDocuments: StoredDocument[] = []

  for (const item of incoming) {
    if (knownHashes.has(item.contentHash)) continue
    knownHashes.add(item.contentHash)

    const document: StoredDocument = {
      id: crypto.randomUUID(),
      name: item.file.name,
      type: item.file.type,
      size: item.file.size,
      lastModified: item.file.lastModified,
      addedAt: Date.now(),
      blob: item.file,
      contentHash: item.contentHash,
      analysisStatus: 'pending',
    }

    await transaction.store.put(document)
    savedDocuments.push(document)
  }

  await transaction.done
  return savedDocuments
}

/** Recupera tutti i documenti salvati. */
export async function getDocuments(): Promise<StoredDocument[]> {
  const database = await databasePromise
  const documents = await database.getAll('documents')
  return documents.sort((a, b) => b.addedAt - a.addedAt)
}

/** Recupera un documento attraverso il suo ID. */
export async function getDocument(
  id: string,
): Promise<StoredDocument | undefined> {
  const database = await databasePromise
  return database.get('documents', id)
}

/** Aggiorna i metadati senza riscrivere o perdere il file originale. */
export async function updateDocument(
  id: string,
  updates: Partial<Omit<StoredDocument, 'id' | 'blob'>>,
): Promise<StoredDocument> {
  const database = await databasePromise
  const transaction = database.transaction('documents', 'readwrite')
  const current = await transaction.store.get(id)

  if (!current) {
    throw new Error('Documento non trovato nell’archivio locale.')
  }

  const updated: StoredDocument = { ...current, ...updates }
  await transaction.store.put(updated)
  await transaction.done
  return updated
}

/** Elimina definitivamente un documento dal database locale. */
export async function deleteDocument(id: string): Promise<void> {
  const database = await databasePromise
  await database.delete('documents', id)
}
