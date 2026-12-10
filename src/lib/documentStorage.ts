import { openDB, type DBSchema } from 'idb'
import type { CircularAnalysis } from './circularAnalyzer'

export type DocumentAnalysisStatus = 'pending' | 'analyzed' | 'confirmed'

export interface StoredDocument {
  id: string
  profileId?: string
  name: string
  type: string
  size: number
  lastModified: number
  addedAt: number
  blob: Blob
  contentHash?: string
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
      'by-profileId': string
    }
  }
}

const DATABASE_NAME = 'belluzzi-agenda'
const DATABASE_VERSION = 3

const databasePromise = openDB<BelluzziDatabase>(
  DATABASE_NAME,
  DATABASE_VERSION,
  {
    upgrade(database, _oldVersion, _newVersion, transaction) {
      let store

      if (!database.objectStoreNames.contains('documents')) {
        store = database.createObjectStore('documents', {
          keyPath: 'id',
        })
      } else {
        store = transaction.objectStore('documents')
      }

      if (!store.indexNames.contains('by-addedAt')) {
        store.createIndex('by-addedAt', 'addedAt')
      }

      if (!store.indexNames.contains('by-profileId')) {
        store.createIndex('by-profileId', 'profileId')
      }
    },
  },
)

/** Calcola l'impronta SHA-256 del contenuto di un file. */
async function hashBlobSha256(blob: Blob): Promise<string> {
  const bytes = await blob.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', bytes)

  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('')
}

/**
 * Assegna al primo profilo i vecchi documenti che non hanno ancora
 * un proprietario. Non modifica i documenti già assegnati.
 */
export async function assignUnownedDocuments(profileId: string): Promise<void> {
  const database = await databasePromise
  const transaction = database.transaction('documents', 'readwrite')
  const documents = await transaction.store.getAll()

  for (const document of documents) {
    if (!document.profileId) {
      await transaction.store.put({
        ...document,
        profileId,
      })
    }
  }

  await transaction.done
}

/** Salva i documenti nuovi e ignora quelli già presenti nello stesso profilo. */
export async function saveDocuments(
  files: File[],
  profileId = 'default',
): Promise<StoredDocument[]> {
  const incoming = await Promise.all(
    files.map(async (file) => ({
      file,
      contentHash: await hashBlobSha256(file),
    })),
  )

  const existingDocuments = await getDocuments(profileId)
  const knownHashes = new Set<string>()

  for (const existing of existingDocuments) {
    const contentHash =
      existing.contentHash ?? await hashBlobSha256(existing.blob)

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
      profileId,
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

/** Recupera tutti i documenti oppure quelli di un singolo profilo. */
export async function getDocuments(
  profileId?: string,
): Promise<StoredDocument[]> {
  const database = await databasePromise

  const documents = profileId
    ? await database.getAllFromIndex('documents', 'by-profileId', profileId)
    : await database.getAll('documents')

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

/** Elimina tutti i documenti appartenenti a un profilo. */
export async function deleteDocumentsForProfile(profileId: string): Promise<void> {
  const database = await databasePromise
  const transaction = database.transaction('documents', 'readwrite')
  const keys = await transaction.store.index('by-profileId').getAllKeys(profileId)

  for (const key of keys) {
    await transaction.store.delete(key)
  }

  await transaction.done
}
