import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from 'react'
import {
  Archive,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Eye,
  FileCheck2,
  FileText,
  Filter,
  Home,
  LoaderCircle,
  MapPin,
  Moon,
  ScanSearch,
  Settings,
  Sun,
  Upload,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react'
import {
  deleteDocument,
  getDocument,
  getDocuments,
  saveDocuments,
  updateDocument,
  type StoredDocument,
} from './lib/documentStorage'
import {
  extractPdfText,
  type PdfReadProgress,
  type PdfTextResult,
} from './lib/pdfReader'
import {
  analyzeCircular,
  type CircularAnalysis,
  type CircularCategory,
  type CircularEvent,
} from './lib/circularAnalyzer'
import './App.css'

type GoogleTokenResponse = {
  access_token?: string
  expires_in?: number
  error?: string
  error_description?: string
}

type GoogleTokenClient = {
  requestAccessToken: (config?: { prompt?: string }) => void
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string
            scope: string
            callback: (response: GoogleTokenResponse) => void
            error_callback?: (error: { type: string; message?: string }) => void
          }) => GoogleTokenClient
        }
      }
    }
  }
}

type Theme = 'light' | 'dark'
type Page = 'overview' | 'relevant' | 'calendar' | 'circulars' | 'archive' | 'settings'
type UserRole = 'student' | 'teacher'

interface UserProfile {
  role: UserRole
  email: string
  studentClass: string
  teacherClasses: string[]
}

interface NavItem {
  id: Page
  label: string
  icon: LucideIcon
}

interface PdfPreview extends PdfTextResult {
  documentId: string
  name: string
  analysis: CircularAnalysis
  status: StoredDocument['analysisStatus']
}

interface BatchProgress {
  current: number
  total: number
  fileName: string
  status: string
  percent: number
}

interface CalendarEntry {
  documentId: string
  circularNumber: string | null
  title: string
  date: string
  startTime: string | null
  endTime: string | null
  location: string | null
  classes: string[]
}

const PROFILE_KEY = 'belluzzi-profile'
const THEME_KEY = 'belluzzi-theme'
const GOOGLE_CLIENT_ID = '532180963533-s16oqf1lf7s0snvpualo9cvhe634scjt.apps.googleusercontent.com'
const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned'

function requestGoogleCalendarToken(): Promise<{ accessToken: string; expiresAt: number }> {
  const oauth = window.google?.accounts?.oauth2
  if (!oauth) {
    return Promise.reject(new Error('Servizio di accesso Google non caricato. Ricarica la pagina e riprova.'))
  }

  return new Promise((resolve, reject) => {
    const tokenClient = oauth.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: GOOGLE_CALENDAR_SCOPE,
      callback: (response) => {
        if (response.error) {
          reject(new Error(response.error_description || response.error))
        } else if (response.access_token) {
          const lifetimeSeconds = response.expires_in ?? 3600
          resolve({
            accessToken: response.access_token,
            expiresAt: Date.now() + lifetimeSeconds * 1000,
          })
        } else {
          reject(new Error('Google non ha restituito un token di autorizzazione.'))
        }
      },
      error_callback: (error) => {
        reject(new Error(error.message || 'La finestra di autorizzazione Google non è stata completata.'))
      },
    })

    // La finestra viene aperta direttamente in risposta al clic dell'utente.
    tokenClient.requestAccessToken({ prompt: 'select_account' })
  })
}

async function makeGoogleEventId(entry: CalendarEntry): Promise<string> {
  // L'ID non deve dipendere da documentId: questo cambia quando una circolare
  // viene eliminata e caricata nuovamente. Usiamo invece i dati stabili
  // dell'appuntamento, così lo stesso evento mantiene sempre lo stesso ID.
  const normalize = (value: string | null | undefined) =>
    (value ?? '').normalize('NFKC').trim().toLocaleLowerCase('it-IT').replace(/\s+/g, ' ')
  const stableEventKey = JSON.stringify([
    normalize(entry.circularNumber),
    normalize(entry.title),
    entry.date,
    entry.startTime ?? '',
    entry.endTime ?? '',
    normalize(entry.location),
    [...entry.classes].map(normalize).sort(),
  ])
  const source = new TextEncoder().encode(stableEventKey)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', source))
  const alphabet = '0123456789abcdefghijklmnopqrstuv'
  let buffer = 0
  let bits = 0
  let encoded = ''

  for (const byte of digest) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      encoded += alphabet[(buffer >>> bits) & 31]
    }
  }

  if (bits > 0) encoded += alphabet[(buffer << (5 - bits)) & 31]
  // Google accetta ID in base32hex: solo 0-9 e a-v.
  return `b${encoded}`
}

function buildGoogleCalendarEvent(entry: CalendarEntry, eventId: string) {
  const description = entry.circularNumber
    ? `Evento estratto dalla circolare n. ${entry.circularNumber}. Classi: ${entry.classes.join(', ') || 'non specificate'}.
Creato con Belluzzi Agenda.`
    : `Evento scolastico. Classi: ${entry.classes.join(', ') || 'non specificate'}.
Creato con Belluzzi Agenda.`

  const event: Record<string, unknown> = {
    id: eventId,
    summary: entry.title,
    description,
    extendedProperties: { private: { belluzziAgendaDocumentId: entry.documentId } },
  }

  if (entry.location) event.location = entry.location

  if (entry.startTime && entry.endTime) {
    event.start = { dateTime: `${entry.date}T${entry.startTime}:00`, timeZone: 'Europe/Rome' }
    event.end = { dateTime: `${entry.date}T${entry.endTime}:00`, timeZone: 'Europe/Rome' }
  } else {
    const [year, month, day] = entry.date.split('-').map(Number)
    const nextDay = new Date(Date.UTC(year!, month! - 1, day! + 1)).toISOString().slice(0, 10)
    event.start = { date: entry.date }
    event.end = { date: nextDay }
  }

  return event
}

const DEFAULT_PROFILE: UserProfile = {
  role: 'student',
  email: '',
  // Manteniamo il valore dimostrativo già usato nelle schermate precedenti.
  studentClass: '5I',
  teacherClasses: [],
}

const navigation: NavItem[] = [
  { id: 'overview', label: 'Panoramica', icon: Home },
  { id: 'relevant', label: 'Per me', icon: Filter },
  { id: 'calendar', label: 'Calendario', icon: CalendarDays },
  { id: 'circulars', label: 'Circolari', icon: FileText },
  { id: 'archive', label: 'Archivio', icon: Archive },
]

function readProfile(): UserProfile {
  try {
    const saved = localStorage.getItem(PROFILE_KEY)
    if (!saved) return DEFAULT_PROFILE
    const parsed = JSON.parse(saved) as Partial<UserProfile>
    return {
      role: parsed.role === 'teacher' ? 'teacher' : 'student',
      email: typeof parsed.email === 'string' ? parsed.email : '',
      studentClass: typeof parsed.studentClass === 'string' ? parsed.studentClass : '5I',
      teacherClasses: Array.isArray(parsed.teacherClasses)
        ? parsed.teacherClasses.filter((item): item is string => typeof item === 'string')
        : [],
    }
  } catch {
    return DEFAULT_PROFILE
  }
}

function isPdfDocument(document: StoredDocument): boolean {
  return document.type === 'application/pdf' || document.name.toLowerCase().endsWith('.pdf')
}

function normalizeClassList(value: string): string[] {
  const parts = value.split(/[\s,;]+/).map((part) => part.trim().toUpperCase()).filter(Boolean)
  const valid = parts.filter((part) => /^[1-5][A-Z]$/.test(part))
  return [...new Set(valid)]
}

function getProfileClasses(profile: UserProfile): string[] {
  return profile.role === 'student'
    ? (profile.studentClass ? [profile.studentClass] : [])
    : profile.teacherClasses
}

/** Filtra per classe e ruolo. I documenti senza destinatari non vengono inclusi automaticamente. */
function isRelevantToProfile(analysis: CircularAnalysis, profile: UserProfile): boolean {
  if (analysis.affectsWholeSchool) return true

  const recipientMatch = profile.role === 'student'
    ? analysis.recipients.includes('Studenti') || analysis.recipients.includes('Tutte le classi')
    : analysis.recipients.includes('Docenti') || analysis.recipients.includes('Tutte le classi')

  if (analysis.classes.length === 0) return recipientMatch

  const profileClasses = getProfileClasses(profile)
  const classMatch = analysis.classes.some((className) => profileClasses.includes(className))
  if (!classMatch) return false

  // Alcune circolari indicano esplicitamente le classi ma non il destinatario.
  return recipientMatch || analysis.recipients.length === 0
}

function canAutomaticallyConfirm(
  analysis: CircularAnalysis,
  profile: UserProfile,
): boolean {
  const recipientMatch = profile.role === 'student'
    ? analysis.recipients.includes('Studenti') ||
      analysis.recipients.includes('Tutte le classi')
    : analysis.recipients.includes('Docenti') ||
      analysis.recipients.includes('Tutte le classi')

  // Le classi indicate esplicitamente possono identificare
  // con certezza i destinatari anche senza una categoria di ruolo.
  if (!analysis.affectsWholeSchool) {
  if (analysis.classes.length > 0) {
    const profileClasses = getProfileClasses(profile)
    const classMatch = analysis.classes.some(
      (className) => profileClasses.includes(className),
    )

    if (!classMatch) return false

    // Se i destinatari sono specificati, devono essere compatibili.
    if (analysis.recipients.length > 0 && !recipientMatch) {
      return false
    }
  } else if (!recipientMatch) {
    // Senza classi specifiche servono destinatari riconosciuti.
    return false
  }
  }

  // Comunicazioni e modifiche dell'orario possono essere
  // riconosciute come pertinenti, ma non generano appuntamenti.
  if (
    analysis.category === 'communication' ||
    analysis.category === 'schedule_change'
  ) {
    return analysis.event === null
  }

  // Solo un vero evento con data e dettagli espliciti può
  // essere aggiunto automaticamente al calendario.
  if (analysis.category !== 'event' || !analysis.event) {
    return false
  }

  const event = analysis.event

  const uncertainWarnings = analysis.warnings.some((warning) =>
    warning.includes('anno della data dell’evento') ||
    warning.includes('giorno della settimana') ||
    warning.includes('Orario dell’evento non riconosciuto') ||
    warning.includes('Luogo dell’evento non riconosciuto'),
  )

  if (uncertainWarnings) return false

  const allDaySchoolEvent = Boolean(
    analysis.affectsWholeSchool && !event.startTime && !event.endTime,
  )

  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(event.date) ||
    (!allDaySchoolEvent && (!event.startTime || !event.endTime || !event.location))
  ) {
    return false
  }

  const eventStart = new Date(`${event.date}T${event.startTime ?? '00:00'}:00`)
  const eventEnd = new Date(`${event.date}T${event.endTime ?? '23:59'}:59`)

  // Verifica che la data sia reale e che gli orari siano validi.
  // Gli eventi passati vengono comunque conservati nello storico:
  // il calendario li separa dagli appuntamenti futuri.
  const validLocalDate =
    eventStart.getFullYear() === Number(event.date.slice(0, 4)) &&
    eventStart.getMonth() + 1 === Number(event.date.slice(5, 7)) &&
    eventStart.getDate() === Number(event.date.slice(8, 10))

  if (
    Number.isNaN(eventStart.getTime()) ||
    Number.isNaN(eventEnd.getTime()) ||
    !validLocalDate ||
    eventEnd <= eventStart
  ) {
    return false
  }

  return true
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatAddedAt(timestamp: number): string {
  return new Intl.DateTimeFormat('it-IT', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(timestamp))
}

function getCategoryLabel(category: CircularCategory): string {
  const labels: Record<CircularCategory, string> = {
    schedule_change: 'Modifica dell’orario',
    event: 'Evento / impegno',
    communication: 'Comunicazione',
    unknown: 'Da verificare',
  }
  return labels[category]
}

function getTodayLabel(): string {
  const value = new Intl.DateTimeFormat('it-IT', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  }).format(new Date())
  return value.charAt(0).toUpperCase() + value.slice(1)
}

function isPastDate(value: string): boolean {
  return new Date(`${value}T23:59:59`).getTime() < Date.now()
}

function getCalendarEntries(documents: StoredDocument[], profile: UserProfile): CalendarEntry[] {
  return documents
    .filter((document) => document.analysisStatus === 'confirmed' && document.analysis?.event)
    .filter((document) => isRelevantToProfile(document.analysis!, profile))
    .map((document) => ({
      documentId: document.id,
      circularNumber: document.analysis?.number ?? null,
      title: document.analysis?.event?.title ?? document.analysis?.subject ?? 'Impegno scolastico',
      date: document.analysis?.event?.date ?? '',
      startTime: document.analysis?.event?.startTime ?? null,
      endTime: document.analysis?.event?.endTime ?? null,
      location: document.analysis?.event?.location ?? null,
      classes: document.analysis?.classes ?? [],
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.startTime ?? '').localeCompare(b.startTime ?? ''))
}

function Sidebar({ activePage, onNavigate, profile }: {
  activePage: Page
  onNavigate: (page: Page) => void
  profile: UserProfile
}) {
  const profileLabel = profile.role === 'student'
    ? `Studente · ${profile.studentClass || 'Classe da impostare'}`
    : `Docente · ${profile.teacherClasses.join(', ') || 'Classi da impostare'}`

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark"><CalendarDays size={21} strokeWidth={2} /></div>
        <div className="brand-text">
          <span className="brand-name">belluzzi</span>
          <span className="brand-caption">AGENDA SCOLASTICA</span>
        </div>
      </div>

      <div className="sidebar-section">
        <span className="sidebar-label">MENU PRINCIPALE</span>
        <nav className="sidebar-nav" aria-label="Navigazione principale">
          {navigation.map((item) => {
            const Icon = item.icon
            const active = activePage === item.id
            return (
              <button key={item.id} type="button" className={`nav-link ${active ? 'active' : ''}`}
                onClick={() => onNavigate(item.id)} aria-current={active ? 'page' : undefined}>
                <Icon size={19} strokeWidth={1.8} />
                <span>{item.label}</span>
              </button>
            )
          })}
        </nav>
      </div>

      <div className="sidebar-bottom">
        <button type="button" className={`nav-link settings-link ${activePage === 'settings' ? 'active' : ''}`}
          onClick={() => onNavigate('settings')}>
          <Settings size={19} strokeWidth={1.8} /><span>Impostazioni</span>
        </button>
        <div className="sidebar-profile">
          <div className="profile-avatar">{profile.role === 'student' ? 'S' : 'D'}</div>
          <div className="profile-details">
            <span className="profile-name">{profile.role === 'student' ? 'Studente' : 'Docente'}</span>
            <span className="profile-class">{profileLabel}</span>
          </div>
        </div>
      </div>
    </aside>
  )
}

function MobileNavigation({ activePage, onNavigate }: {
  activePage: Page
  onNavigate: (page: Page) => void
}) {
  const items = [...navigation, { id: 'settings' as Page, label: 'Impostazioni', icon: Settings }]
  return (
    <nav className="mobile-navigation" aria-label="Navigazione mobile">
      {items.map((item) => {
        const Icon = item.icon
        const active = activePage === item.id
        return (
          <button key={item.id} type="button" className={`mobile-nav-link ${active ? 'active' : ''}`}
            onClick={() => onNavigate(item.id)} aria-current={active ? 'page' : undefined}>
            <Icon size={20} strokeWidth={1.8} /><span>{item.label}</span>
          </button>
        )
      })}
    </nav>
  )
}

function PageHeading({ eyebrow, title, description, action }: {
  eyebrow: string
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <div className="page-heading">
      <div className="page-heading-text">
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p className="page-description">{description}</p>
      </div>
      {action && <div className="page-heading-action">{action}</div>}
    </div>
  )
}

function DocumentRow({ document, onRemove, onRead, readingDocumentId }: {
  document: StoredDocument
  onRemove: (id: string) => void
  onRead: (id: string) => void
  readingDocumentId: string | null
}) {
  const pdf = isPdfDocument(document)
  const isReading = readingDocumentId === document.id
  const statusLabel = document.analysisStatus === 'confirmed'
    ? 'Confermata'
    : document.analysisStatus === 'analyzed'
      ? 'Da verificare'
      : 'Non analizzata'

  return (
    <div className="selected-file-row">
      <div className="selected-file-icon"><FileText size={18} /></div>
      <div className="selected-file-details">
        <strong title={document.name}>{document.name}</strong>
        <span>{formatFileSize(document.size)} · Caricato il {formatAddedAt(document.addedAt)}</span>
        {document.analysisStatus && <span className={`document-status ${document.analysisStatus}`}>{statusLabel}</span>}
      </div>
      <div className="document-actions">
        {pdf && (
          <button type="button" className="read-document-button" disabled={readingDocumentId !== null}
            onClick={() => onRead(document.id)}
            title={document.analysis ? 'Rivedi analisi' : 'Analizza documento'}>
            {isReading ? <LoaderCircle size={15} className="spin" /> : <Eye size={15} />}
            <span>{isReading ? 'Lettura...' : document.analysis ? 'Rivedi' : 'Analizza'}</span>
          </button>
        )}
        <button type="button" className="remove-file-button" aria-label={`Elimina ${document.name}`}
          title="Elimina documento" onClick={() => onRemove(document.id)}>
          <X size={17} />
        </button>
      </div>
    </div>
  )
}

function EventRow({ entry, onReview }: { entry: CalendarEntry; onReview: (id: string) => void }) {
  const date = new Date(`${entry.date}T12:00:00`)
  const day = date.toLocaleDateString('it-IT', { day: '2-digit' })
  const month = date.toLocaleDateString('it-IT', { month: 'short' }).replace('.', '').toUpperCase()
  const past = isPastDate(entry.date)
  return (
    <article className="event-row">
      <div className={`event-date ${past ? 'green' : 'blue'}`}>
        <span className="event-day">{day}</span><span className="event-month">{month}</span>
      </div>
      <div className="event-content">
        <div className="event-heading">
          <h3>{entry.title}</h3>
          <span className={`event-category ${past ? 'green' : 'blue'}`}>{past ? 'Passato' : 'Confermato'}</span>
        </div>
        <p className="event-weekday">{new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(date)}</p>
        <div className="event-meta">
          {entry.startTime && entry.endTime && <span><Clock3 size={14} />{entry.startTime} – {entry.endTime}</span>}
          {entry.location && <span><MapPin size={14} />{entry.location}</span>}
          {entry.classes.length > 0 && <span><Users size={14} />{entry.classes.join(', ')}</span>}
        </div>
      </div>
      <button type="button" className="event-review-button" onClick={() => onReview(entry.documentId)} title="Apri circolare">
        <ChevronRight size={18} />
      </button>
    </article>
  )
}

function PdfPreviewModal({ preview, onClose, onSave, saving }: {
  preview: PdfPreview
  onClose: () => void
  onSave: (analysis: CircularAnalysis, confirm: boolean) => Promise<void>
  saving: boolean
}) {
  const [analysis, setAnalysis] = useState<CircularAnalysis>(() => structuredClone(preview.analysis))
  const [classesText, setClassesText] = useState(preview.analysis.classes.join(', '))
  const [recipientsText, setRecipientsText] = useState(preview.analysis.recipients.join(', '))
  const [eventEnabled, setEventEnabled] = useState(Boolean(preview.analysis.event))
  const [showText, setShowText] = useState(false)

  function updateAnalysis<K extends keyof CircularAnalysis>(key: K, value: CircularAnalysis[K]) {
    setAnalysis((current) => ({ ...current, [key]: value }))
  }

  function updateEvent(patch: Partial<CircularEvent>) {
    setAnalysis((current) => ({
      ...current,
      category: 'event',
      event: {
        title: current.event?.title ?? current.subject ?? 'Impegno scolastico',
        date: current.event?.date ?? current.effectiveDate ?? current.publicationDate ?? '',
        startTime: current.event?.startTime ?? null,
        endTime: current.event?.endTime ?? null,
        location: current.event?.location ?? null,
        ...patch,
      },
    }))
  }

  function handleEventToggle(enabled: boolean) {
    setEventEnabled(enabled)
    if (enabled) {
      updateEvent({})
    } else {
      setAnalysis((current) => ({ ...current, event: null }))
    }
  }

  async function submit(confirm: boolean) {
    const updated: CircularAnalysis = {
      ...analysis,
      classes: normalizeClassList(classesText),
      recipients: recipientsText.split(',').map((item) => item.trim()).filter(Boolean),
      event: eventEnabled ? analysis.event : null,
    }
    await onSave(updated, confirm)
  }

  return (
    <div className="pdf-modal-backdrop">
      <section className="pdf-modal review-modal" role="dialog" aria-modal="true" aria-labelledby="pdf-preview-title">
        <header className="pdf-modal-header">
          <div className="pdf-modal-heading">
            <FileText size={20} />
            <div>
              <h2 id="pdf-preview-title">{preview.name}</h2>
              <span>{preview.pageCount} pagine · {preview.ocrUsed ? 'OCR italiano' : 'Testo digitale'} · Revisione dati</span>
            </div>
          </div>
          <button type="button" className="remove-file-button" onClick={onClose} aria-label="Chiudi anteprima"><X size={20} /></button>
        </header>

        <div className="pdf-modal-body review-modal-body">
          <div className="review-intro">
            <div><p className="analysis-eyebrow">REVISIONE DELLA CIRCOLARE</p><h3>Controlla e correggi i dati riconosciuti</h3></div>
            <span className={`document-status ${preview.status ?? 'analyzed'}`}>{preview.status === 'confirmed' ? 'Già confermata' : 'Da verificare'}</span>
          </div>

          {analysis.warnings.length > 0 && (
            <div className="analysis-warnings">
              <strong>Attenzione: controlli suggeriti</strong>
              <ul>{analysis.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}</ul>
            </div>
          )}

          <div className="review-fields-grid">
            <label className="review-field"><span>Numero circolare</span><input value={analysis.number ?? ''} onChange={(event) => updateAnalysis('number', event.target.value || null)} placeholder="Es. 275" /></label>
            <label className="review-field"><span>Data pubblicazione</span><input type="date" value={analysis.publicationDate ?? ''} onChange={(event) => updateAnalysis('publicationDate', event.target.value || null)} /></label>
            <label className="review-field review-field-wide"><span>Oggetto</span><input value={analysis.subject ?? ''} onChange={(event) => updateAnalysis('subject', event.target.value || null)} placeholder="Oggetto della circolare" /></label>
            <label className="review-field"><span>Categoria</span><select value={analysis.category} onChange={(event) => updateAnalysis('category', event.target.value as CircularCategory)}>
              <option value="event">Evento / impegno</option><option value="schedule_change">Modifica dell’orario</option><option value="communication">Comunicazione</option><option value="unknown">Da verificare</option>
            </select></label>
            <label className="review-field"><span>Ambito</span><select value={analysis.scope} onChange={(event) => updateAnalysis('scope', event.target.value as CircularAnalysis['scope'])}>
              <option value="specific_classes">Classi specifiche</option><option value="school_wide">Comunicazione generale</option><option value="unspecified">Da verificare</option>
            </select></label>
            <label className="review-field review-field-wide"><span>Destinatari (separati da virgola)</span><input value={recipientsText} onChange={(event) => setRecipientsText(event.target.value)} placeholder="Studenti, Docenti, Famiglie" /></label>
            <label className="review-field review-field-wide"><span>Classi (separate da virgola)</span><input value={classesText} onChange={(event) => setClassesText(event.target.value)} placeholder="5I, 5A, 3B" /></label>
            <label className="review-field"><span>Data di decorrenza</span><input type="date" value={analysis.effectiveDate ?? ''} onChange={(event) => updateAnalysis('effectiveDate', event.target.value || null)} /></label>
          </div>

          <section className="review-event-section">
            <label className="review-event-toggle">
              <input type="checkbox" checked={eventEnabled} onChange={(event) => handleEventToggle(event.target.checked)} />
              <span><strong>Questa circolare contiene un evento da inserire nel calendario</strong><small>Attivala soltanto per un impegno con una data specifica.</small></span>
            </label>
            {eventEnabled && analysis.event && (
              <div className="review-fields-grid event-fields-grid">
                <label className="review-field review-field-wide"><span>Titolo evento</span><input value={analysis.event.title} onChange={(event) => updateEvent({ title: event.target.value })} /></label>
                <label className="review-field"><span>Data evento</span><input type="date" value={analysis.event.date} onChange={(event) => updateEvent({ date: event.target.value })} /></label>
                <label className="review-field"><span>Luogo</span><input value={analysis.event.location ?? ''} onChange={(event) => updateEvent({ location: event.target.value || null })} placeholder="Aula magna" /></label>
                <label className="review-field"><span>Ora inizio</span><input type="time" value={analysis.event.startTime ?? ''} onChange={(event) => updateEvent({ startTime: event.target.value || null })} /></label>
                <label className="review-field"><span>Ora fine</span><input type="time" value={analysis.event.endTime ?? ''} onChange={(event) => updateEvent({ endTime: event.target.value || null })} /></label>
              </div>
            )}
          </section>

          <button type="button" className="extracted-text-toggle" onClick={() => setShowText((value) => !value)}>
            <Eye size={16} /> {showText ? 'Nascondi testo estratto' : 'Mostra testo estratto'}
          </button>
          {showText && <pre className="pdf-text-preview review-extracted-text">{preview.text || 'Nessun testo riconosciuto.'}</pre>}
        </div>

        <footer className="pdf-modal-footer review-modal-footer">
          <span>Il salvataggio resta sul dispositivo. Verifica prima di confermare.</span>
          <div className="review-footer-actions">
            <button type="button" className="secondary-button" disabled={saving} onClick={() => void submit(false)}>Salva bozza</button>
            <button type="button" className="primary-button" disabled={saving} onClick={() => void submit(true)}>
              {saving ? <LoaderCircle size={15} className="spin" /> : <Check size={16} />}
              {saving ? 'Salvataggio...' : 'Conferma e salva'}
            </button>
          </div>
        </footer>
      </section>
    </div>
  )
}

function OverviewPage({ profile, documents, events, onNavigate, onReviewDocument }: {
  profile: UserProfile
  documents: StoredDocument[]
  events: CalendarEntry[]
  onNavigate: (page: Page) => void
  onReviewDocument: (id: string) => void
}) {
  const relevant = documents.filter((document) => document.analysis && isRelevantToProfile(document.analysis, profile))
  const pending = documents.filter((document) => document.analysisStatus !== 'confirmed')
  const upcoming = events.filter((event) => !isPastDate(event.date)).slice(0, 4)

  return (
    <div className="page-content">
      <PageHeading eyebrow={getTodayLabel()} title="La tua agenda" description="Le circolari e gli impegni scolastici che riguardano il tuo profilo."
        action={<button type="button" className="primary-button" onClick={() => onNavigate('circulars')}><ScanSearch size={17} /><span>Analizza circolari</span></button>} />

      <div className="overview-stats-grid">
        <button type="button" className="overview-stat" onClick={() => onNavigate('relevant')}><span>Circolari pertinenti</span><strong>{relevant.length}</strong><small>In base al tuo profilo</small></button>
        <button type="button" className="overview-stat" onClick={() => onNavigate('calendar')}><span>Eventi confermati</span><strong>{events.length}</strong><small>Nel calendario personale</small></button>
        <button type="button" className="overview-stat" onClick={() => onNavigate('circulars')}><span>Da analizzare o verificare</span><strong>{pending.length}</strong><small>Documenti non confermati</small></button>
      </div>

      <div className="dashboard-grid">
        <div className="main-column">
          <section className="content-section">
            <div className="section-heading"><div><h2>Prossimi impegni</h2><p>Solo eventi che hai confermato.</p></div><button type="button" className="text-button" onClick={() => onNavigate('calendar')}>Apri calendario <ChevronRight size={16} /></button></div>
            {upcoming.length ? <div className="event-list">{upcoming.map((entry) => <EventRow key={`${entry.documentId}-${entry.date}`} entry={entry} onReview={onReviewDocument} />)}</div> : <div className="empty-inline"><div className="empty-inline-icon"><CalendarDays size={21} /></div><div className="empty-inline-text"><strong>Nessun evento confermato</strong><span>Analizza le circolari e conferma gli impegni che ti riguardano.</span></div><button type="button" className="secondary-button" onClick={() => onNavigate('circulars')}>Vai alle circolari</button></div>}
          </section>
          <section className="content-section"><div className="section-heading"><div><h2>Circolari per te</h2><p>Documenti che corrispondono al tuo ruolo e alle tue classi.</p></div><button type="button" className="text-button" onClick={() => onNavigate('relevant')}>Vedi tutte <ChevronRight size={16} /></button></div>
            <div className="empty-inline"><div className="empty-inline-icon"><FileCheck2 size={21} /></div><div className="empty-inline-text"><strong>{relevant.length} circolari pertinenti individuate</strong><span>Apri la sezione dedicata per consultarle e controllarne lo stato.</span></div><button type="button" className="secondary-button" onClick={() => onNavigate('relevant')}>Apri risultati</button></div>
          </section>
        </div>
        <aside className="side-column">
          <section className="side-panel"><p className="panel-eyebrow">IL TUO PROFILO</p><div className="class-profile"><div className="class-mark">{profile.role === 'student' ? (profile.studentClass || '—') : 'D'}</div><div className="class-profile-text"><strong>{profile.role === 'student' ? 'Studente' : 'Docente'}</strong><span>{profile.email || 'Email non impostata'}</span></div></div><div className="panel-divider" /><p className="panel-description">{profile.role === 'student' ? `Vengono considerate le circolari destinate agli studenti e alla classe ${profile.studentClass || 'non impostata'}.` : `Vengono considerate le circolari destinate ai docenti e alle classi ${profile.teacherClasses.join(', ') || 'non impostate'}.`}</p><button type="button" className="text-button" onClick={() => onNavigate('settings')}>Modifica profilo <ChevronRight size={16} /></button></section>
          <section className="side-panel archive-panel"><div className="archive-panel-heading"><div className="archive-panel-icon"><Archive size={19} /></div><span>ARCHIVIO LOCALE</span></div><h3>{documents.length} documenti salvati</h3><p>I file originali e i testi analizzati restano nel browser di questo dispositivo.</p><button type="button" className="text-button" onClick={() => onNavigate('archive')}>Vai all'archivio <ChevronRight size={16} /></button></section>
        </aside>
      </div>
    </div>
  )
}

function RelevantPage({ documents, profile, onReview }: {
  documents: StoredDocument[]
  profile: UserProfile
  onReview: (id: string) => void
}) {
  const relevant = documents.filter((document) => document.analysis && isRelevantToProfile(document.analysis, profile))
  return (
    <div className="page-content">
      <PageHeading eyebrow="FILTRO PERSONALE" title="Circolari per me" description="Documenti individuati in base al ruolo e alle classi del tuo profilo." />
      {relevant.length === 0 ? <div className="archive-empty"><div className="archive-empty-icon"><Filter size={27} /></div><h2>Nessuna circolare pertinente individuata</h2><p>Controlla il profilo oppure analizza i documenti caricati. Le circolari non ancora analizzate non possono essere filtrate.</p></div> : <div className="selected-files"><div className="selected-files-heading"><h3>{relevant.length} circolari pertinenti</h3><span>{profile.role === 'student' ? `Classe ${profile.studentClass}` : `${profile.teacherClasses.length} classi`}</span></div>{relevant.map((document) => <div className="relevant-document-row" key={document.id}><div className="relevant-document-main"><strong>{document.analysis?.subject || document.name}</strong><span>Circolare {document.analysis?.number ? `n. ${document.analysis.number}` : ''} · {getCategoryLabel(document.analysis!.category)}</span><small>{document.analysis?.classes.length ? document.analysis.classes.join(', ') : 'Comunicazione generale'}</small></div><div className="relevant-document-actions"><span className={`document-status ${document.analysisStatus ?? 'analyzed'}`}>{document.analysisStatus === 'confirmed' ? 'Confermata' : 'Da verificare'}</span><button type="button" className="secondary-button" onClick={() => onReview(document.id)}>Apri revisione</button></div></div>)}</div>}
    </div>
  )
}

function getCalendarDateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function CalendarPage({ entries, onReview, onAddToGoogleCalendar, googleCalendarSyncing, googleCalendarMessage }: {
  entries: CalendarEntry[]
  onReview: (id: string) => void
  onAddToGoogleCalendar: () => void
  googleCalendarSyncing: boolean
  googleCalendarMessage: string | null
}) {
  const today = new Date()
  const [displayMonth, setDisplayMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1))
  const [selectedDate, setSelectedDate] = useState(() => {
    const todayKey = getCalendarDateKey(today)
    if (entries.some((entry) => entry.date === todayKey)) return todayKey

    const currentMonthEntries = entries
      .filter((entry) => entry.date.startsWith(`${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`))
      .sort((a, b) => a.date.localeCompare(b.date))

    return currentMonthEntries[0]?.date ?? todayKey
  })

  const year = displayMonth.getFullYear()
  const month = displayMonth.getMonth()
  const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const totalCells = Math.ceil((firstWeekday + daysInMonth) / 7) * 7
  const calendarDays = Array.from(
    { length: totalCells },
    (_, index) => new Date(year, month, index - firstWeekday + 1),
  )
  const weekdays = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom']
  const entriesByDate = new Map<string, CalendarEntry[]>()

  for (const entry of entries) {
    const dayEntries = entriesByDate.get(entry.date) ?? []
    dayEntries.push(entry)
    entriesByDate.set(entry.date, dayEntries)
  }

  const selectedEntries = entriesByDate.get(selectedDate) ?? []
  const monthLabel = new Intl.DateTimeFormat('it-IT', {
    month: 'long',
    year: 'numeric',
  }).format(displayMonth)
  const selectedDateLabel = new Intl.DateTimeFormat('it-IT', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${selectedDate}T12:00:00`))
  const todayKey = getCalendarDateKey(today)

  function changeMonth(offset: number) {
    const nextMonth = new Date(year, month + offset, 1)
    setDisplayMonth(nextMonth)

    const nextMonthPrefix = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}`
    const firstEvent = entries
      .filter((entry) => entry.date.startsWith(nextMonthPrefix))
      .sort((a, b) => a.date.localeCompare(b.date))[0]

    setSelectedDate(firstEvent?.date ?? getCalendarDateKey(nextMonth))
  }

  function goToToday() {
    const current = new Date()
    setDisplayMonth(new Date(current.getFullYear(), current.getMonth(), 1))
    setSelectedDate(getCalendarDateKey(current))
  }

  return (
    <div className="page-content">
      <PageHeading
        eyebrow="IMPEGNI SCOLASTICI"
        title="Calendario"
        description="Consulta gli appuntamenti del mese, seleziona un giorno e apri la circolare collegata all'evento."
        action={(
          <button
            type="button"
            className="primary-button"
            disabled={entries.length === 0 || googleCalendarSyncing}
            onClick={onAddToGoogleCalendar}
            title="Aggiunge gli eventi direttamente al calendario Google autorizzato"
          >
            {googleCalendarSyncing ? <LoaderCircle size={16} className="spin" /> : <CalendarDays size={16} />}
            <span>{googleCalendarSyncing ? 'Aggiunta in corso…' : 'Aggiungi eventi a Google Calendar'}</span>
          </button>
        )}
      />

      <section className="calendar-section calendar-month-section">
        <div className="calendar-toolbar">
          <div className="calendar-toolbar-title">
            <h2>{monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1)}</h2>
            <p>{entries.length} eventi nel calendario personale</p>
          </div>
          <div className="calendar-month-actions">
            <button type="button" className="calendar-nav-button" onClick={() => changeMonth(-1)} aria-label="Mese precedente" title="Mese precedente">
              <ChevronLeft size={18} />
            </button>
            <button type="button" className="calendar-today-button" onClick={goToToday}>Oggi</button>
            <button type="button" className="calendar-nav-button" onClick={() => changeMonth(1)} aria-label="Mese successivo" title="Mese successivo">
              <ChevronRight size={18} />
            </button>
          </div>
        </div>

        <div className="calendar-month-card">
          <div className="calendar-weekdays" aria-hidden="true">
            {weekdays.map((weekday) => <div className="calendar-weekday" key={weekday}>{weekday}</div>)}
          </div>
          <div className="calendar-month-grid" role="group" aria-label="Giorni del mese">
            {calendarDays.map((date) => {
              const dateKey = getCalendarDateKey(date)
              const dayEntries = entriesByDate.get(dateKey) ?? []
              const outsideMonth = date.getMonth() !== month
              const selected = dateKey === selectedDate
              const isToday = dateKey === todayKey
              const dateLabel = new Intl.DateTimeFormat('it-IT', {
                weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
              }).format(date)
              const className = [
                'calendar-day',
                outsideMonth ? 'outside-month' : '',
                selected ? 'selected' : '',
                isToday ? 'today' : '',
                dayEntries.length > 0 ? 'has-events' : '',
              ].filter(Boolean).join(' ')

              return (
                <button
                  type="button"
                  key={dateKey}
                  className={className}
                  aria-pressed={selected}
                  aria-label={`${dateLabel}${dayEntries.length ? `, ${dayEntries.length} eventi` : ', nessun evento'}`}
                  onClick={() => {
                    setSelectedDate(dateKey)
                    if (outsideMonth) setDisplayMonth(new Date(date.getFullYear(), date.getMonth(), 1))
                  }}
                >
                  <span className="calendar-day-number">{date.getDate()}</span>
                  {dayEntries.length > 0 && (
                    <span className="calendar-day-count">
                      <span className="calendar-day-dot" />
                      {dayEntries.length} {dayEntries.length === 1 ? 'evento' : 'eventi'}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </div>

        <section className="calendar-selected-day" aria-live="polite">
          <div className="calendar-selected-heading">
            <div>
              <p className="eyebrow">GIORNO SELEZIONATO</p>
              <h3>{selectedDateLabel.charAt(0).toUpperCase() + selectedDateLabel.slice(1)}</h3>
            </div>
            <span>{selectedEntries.length} {selectedEntries.length === 1 ? 'evento' : 'eventi'}</span>
          </div>
          {selectedEntries.length > 0 ? (
            <div className="event-list">
              {selectedEntries.map((entry) => (
                <EventRow key={`${entry.documentId}-${entry.date}`} entry={entry} onReview={onReview} />
              ))}
            </div>
          ) : (
            <div className="calendar-empty-day">
              <CalendarDays size={20} />
              <span>Nessun impegno previsto per questo giorno.</span>
            </div>
          )}
        </section>

        {googleCalendarMessage && (
          <p className="calendar-google-message" role="status" aria-live="polite">
            {googleCalendarMessage}
          </p>
        )}
        <p className="demo-disclaimer">
          Gli eventi vengono aggiunti direttamente al calendario principale dell'account Google che autorizzi. Gli eventi già aggiunti non vengono duplicati.
        </p>
      </section>
    </div>
  )
}
function CircularsPage({ documents, isLoading, isSaving, error, onFilesSelected, onRemoveDocument, onReadDocument, readingDocumentId, onAnalyzeAll, batchProgress, batchRunning, batchErrors }: {
  documents: StoredDocument[]
  isLoading: boolean
  isSaving: boolean
  error: string | null
  onFilesSelected: (event: ChangeEvent<HTMLInputElement>) => void
  onRemoveDocument: (id: string) => void
  onReadDocument: (id: string) => void
  readingDocumentId: string | null
  onAnalyzeAll: () => void
  batchProgress: BatchProgress | null
  batchRunning: boolean
  batchErrors: string[]
}) {
  const pdfCount = documents.filter(isPdfDocument).length
  const unconfirmedCount = documents.filter((document) => isPdfDocument(document) && document.analysisStatus !== 'confirmed').length
  const otherCount = documents.length - pdfCount
  return (
    <div className="page-content">
      <PageHeading eyebrow="GESTIONE DOCUMENTI" title="Circolari" description="Carica più documenti e avvia l'analisi automatica sul dispositivo." action={<button type="button" className="primary-button" disabled={batchRunning || unconfirmedCount === 0} onClick={onAnalyzeAll}><ScanSearch size={17} /><span>{batchRunning ? 'Analisi in corso...' : 'Analizza tutte le circolari'}</span></button>} />
      <section className="content-section upload-section">
        <div className="section-heading"><div><h2>Carica nuovi documenti</h2><p>Seleziona più file contemporaneamente.</p></div></div>
        <label className="upload-dropzone" htmlFor="circular-files">
          <input id="circular-files" type="file" accept=".pdf,.docx,.png,.jpg,.jpeg,.webp" multiple onChange={onFilesSelected} />
          <div className="upload-icon"><Upload size={24} /></div><strong>Seleziona le circolari da caricare</strong><span>Clicca qui per scegliere file dal dispositivo.</span><span className="accepted-formats">PDF, DOCX, PNG, JPG e WEBP</span>
        </label>
        {isSaving && <div className="upload-information">Salvataggio dei documenti in corso...</div>}
        {error && <div className="upload-information" role="alert"><strong>Attenzione</strong><p>{error}</p></div>}
        {batchProgress && <div className="batch-progress-panel"><div className="batch-progress-heading"><strong>{batchRunning ? 'Analisi dei documenti' : 'Analisi completata'}</strong><span>{batchProgress.current}/{batchProgress.total} PDF</span></div><div className="batch-progress-track"><div className="batch-progress-value" style={{ width: `${batchProgress.percent}%` }} /></div><p>{batchProgress.fileName ? `${batchProgress.fileName} · ` : ''}{batchProgress.status}</p></div>}
        {batchErrors.length > 0 && <div className="upload-information" role="alert"><strong>Documenti non analizzati</strong><ul>{batchErrors.map((message) => <li key={message}>{message}</li>)}</ul></div>}
        <div className="selected-files"><div className="selected-files-heading"><h3>Documenti salvati</h3><span>{documents.length} file · {pdfCount} PDF</span></div>
          {isLoading ? <div className="upload-information">Caricamento dell'archivio...</div> : documents.length === 0 ? <div className="empty-inline"><div className="empty-inline-icon"><FileText size={21} /></div><div className="empty-inline-text"><strong>Nessuna circolare presente</strong><span>Carica un documento per iniziare.</span></div></div> : documents.map((document) => <DocumentRow key={document.id} document={document} onRemove={onRemoveDocument} onRead={onReadDocument} readingDocumentId={readingDocumentId} />)}
        </div>
        <div className="upload-information"><strong>Analisi disponibile in questa fase</strong><p>Il pulsante analizza in sequenza tutti i PDF non ancora confermati. I testi estratti vengono salvati localmente per evitare di ripetere l'OCR. DOCX e immagini singole sono visibili nell'archivio ma richiedono ancora l'integrazione dei rispettivi lettori.</p>{otherCount > 0 && <p>{otherCount} documenti non PDF: saranno supportati in una fase successiva.</p>}</div>
      </section>
    </div>
  )
}

function ArchivePage({ documents, isLoading, onRemoveDocument, onReadDocument, readingDocumentId }: {
  documents: StoredDocument[]
  isLoading: boolean
  onRemoveDocument: (id: string) => void
  onReadDocument: (id: string) => void
  readingDocumentId: string | null
}) {
  return (
    <div className="page-content"><PageHeading eyebrow="DOCUMENTI PERSONALI" title="Archivio" description="Tutti i file originali e le analisi conservate sul dispositivo." />
      <section className="content-section archive-content">{isLoading ? <div className="archive-empty"><p>Caricamento archivio...</p></div> : documents.length === 0 ? <div className="archive-empty"><div className="archive-empty-icon"><Archive size={27} /></div><h2>Il tuo archivio è ancora vuoto</h2><p>Le circolari che caricherai saranno conservate in questa sezione.</p><span>Nessun documento presente.</span></div> : <div className="selected-files"><div className="selected-files-heading"><h3>Tutti i documenti</h3><span>{documents.length} documenti</span></div>{documents.map((document) => <DocumentRow key={document.id} document={document} onRemove={onRemoveDocument} onRead={onReadDocument} readingDocumentId={readingDocumentId} />)}</div>}</section>
    </div>
  )
}

function SettingsPage({ theme, onThemeChange, profile, onSaveProfile }: {
  theme: Theme
  onThemeChange: (theme: Theme) => void
  profile: UserProfile
  onSaveProfile: (profile: UserProfile) => void
}) {
  const [role, setRole] = useState<UserRole>(profile.role)
  const [email, setEmail] = useState(profile.email)
  const [studentClass, setStudentClass] = useState(profile.studentClass)
  const [teacherClasses, setTeacherClasses] = useState(profile.teacherClasses.join(', '))
  const [message, setMessage] = useState('')

  function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!email.trim()) {
      setMessage('Inserisci la tua email istituzionale.')
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setMessage('Inserisci un indirizzo email valido.')
      return
    }
    const classes = normalizeClassList(teacherClasses)
    if (role === 'student' && !normalizeClassList(studentClass).length) {
      setMessage('Inserisci una classe valida, ad esempio 5I.')
      return
    }
    if (role === 'teacher' && classes.length === 0) {
      setMessage('Inserisci almeno una classe, ad esempio 3A, 4B, 5I.')
      return
    }
    onSaveProfile({ role, email: email.trim(), studentClass: normalizeClassList(studentClass)[0] ?? '', teacherClasses: classes })
    setMessage('Profilo salvato su questo dispositivo.')
  }

  return (
    <div className="page-content"><PageHeading eyebrow="PERSONALIZZAZIONE" title="Impostazioni" description="Scegli il tema e configura il profilo usato per filtrare le circolari." />
      <section className="content-section settings-section">
        <div className="settings-group"><div className="settings-group-heading"><h2>Aspetto</h2><p>Scegli il tema che preferisci.</p></div>
          <div className="theme-options">
            <button type="button" className={`theme-option ${theme === 'light' ? 'selected' : ''}`} onClick={() => onThemeChange('light')} aria-pressed={theme === 'light'}><Sun size={21} /><span><strong>Tema chiaro</strong><small>Interfaccia luminosa</small></span><span className="theme-radio" /></button>
            <button type="button" className={`theme-option ${theme === 'dark' ? 'selected' : ''}`} onClick={() => onThemeChange('dark')} aria-pressed={theme === 'dark'}><Moon size={21} /><span><strong>Tema scuro</strong><small>Ideale in ambienti poco illuminati</small></span><span className="theme-radio" /></button>
          </div>
        </div>
        <div className="settings-divider" />
        <form className="settings-group profile-settings-form" onSubmit={saveProfile}>
          <div className="settings-group-heading"><h2>Profilo scolastico</h2><p>Questi dati restano nel browser e servono soltanto per filtrare le circolari. L'email non viene autenticata.</p></div>
          <div className="review-fields-grid">
            <label className="review-field"><span>Tipo di profilo</span><select value={role} onChange={(event) => setRole(event.target.value as UserRole)}><option value="student">Studente</option><option value="teacher">Docente</option></select></label>
            <label className="review-field"><span>Email istituzionale</span><input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="nome@ittsrimini.edu.it" /></label>
            {role === 'student' ? <label className="review-field"><span>Classe</span><input value={studentClass} onChange={(event) => setStudentClass(event.target.value.toUpperCase())} placeholder="5I" /></label> : <label className="review-field review-field-wide"><span>Classi in cui insegni</span><input value={teacherClasses} onChange={(event) => setTeacherClasses(event.target.value.toUpperCase())} placeholder="3A, 4B, 5I" /><small>Separa le classi con una virgola. Sono accettati codici come 1F, 3N, 4L e 5I.</small></label>}
          </div>
          <div className="profile-save-row"><button type="submit" className="primary-button"><Check size={16} />Salva profilo</button>{message && <span role="status">{message}</span>}</div>
          <p className="settings-note">Questa è una configurazione locale, non un sistema di autenticazione della scuola. Per verificare l'identità degli account servirebbe un servizio istituzionale, non previsto dai vincoli attuali.</p>
        </form>
      </section>
    </div>
  )
}


type GoogleCalendarSyncResult = {
  created: number
  alreadyPresent: number
  failures: string[]
}

async function syncEntriesToGoogleCalendar(
  entries: CalendarEntry[],
  accessToken: string,
): Promise<GoogleCalendarSyncResult> {
  let created = 0
  let alreadyPresent = 0
  const failures: string[] = []
  const baseUrl = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  }

  for (const entry of entries) {
    try {
      const eventId = await makeGoogleEventId(entry)
      const eventUrl = `${baseUrl}/${eventId}`
      const eventBody = buildGoogleCalendarEvent(entry, eventId)
      const response = await fetch(baseUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(eventBody),
      })

      if (response.status === 401) {
        throw new Error('GOOGLE_ACCESS_TOKEN_EXPIRED')
      }

      if (response.status === 409) {
        // Lo stesso ID esiste già. GET distingue un evento attivo da uno
        // cancellato manualmente dall'utente nel calendario principale.
        const existingResponse = await fetch(eventUrl, {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
        })

        if (existingResponse.status === 401) {
          throw new Error('GOOGLE_ACCESS_TOKEN_EXPIRED')
        }

        if (existingResponse.status === 404) {
          // Il record potrebbe essere scomparso tra il POST e il GET:
          // riprova una sola volta a creare l'evento con lo stesso ID.
          const retryResponse = await fetch(baseUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(eventBody),
          })
          if (retryResponse.status === 401) {
            throw new Error('GOOGLE_ACCESS_TOKEN_EXPIRED')
          }
          if (retryResponse.ok) {
            created += 1
          } else if (retryResponse.status === 409) {
            alreadyPresent += 1
          } else {
            const details = await retryResponse.json().catch(() => null) as { error?: { message?: string } } | null
            failures.push(`${entry.title}: ${details?.error?.message || `errore HTTP ${retryResponse.status}`}`)
          }
          continue
        }

        if (!existingResponse.ok) {
          const details = await existingResponse.json().catch(() => null) as { error?: { message?: string } } | null
          failures.push(`${entry.title}: impossibile verificare l'evento esistente (${details?.error?.message || `HTTP ${existingResponse.status}`})`)
          continue
        }

        const existingEvent = await existingResponse.json() as { status?: string }
        if (existingEvent.status === 'cancelled') {
          // Gli eventi eliminati sul calendario dell'organizzatore possono
          // essere ripristinati finché Google ne conserva il record.
          const restoreResponse = await fetch(eventUrl, {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ ...eventBody, status: 'confirmed' }),
          })

          if (restoreResponse.status === 401) {
            throw new Error('GOOGLE_ACCESS_TOKEN_EXPIRED')
          }
          if (!restoreResponse.ok) {
            const details = await restoreResponse.json().catch(() => null) as { error?: { message?: string } } | null
            failures.push(`${entry.title}: ripristino non riuscito (${details?.error?.message || `HTTP ${restoreResponse.status}`})`)
          } else {
            created += 1
          }
        } else {
          alreadyPresent += 1
        }
        continue
      }

      if (!response.ok) {
        const details = await response.json().catch(() => null) as { error?: { message?: string } } | null
        failures.push(`${entry.title}: ${details?.error?.message || `errore HTTP ${response.status}`}`)
        continue
      }

      created += 1
    } catch (error) {
      if (error instanceof Error && error.message === 'GOOGLE_ACCESS_TOKEN_EXPIRED') {
        throw error
      }
      failures.push(`${entry.title}: ${error instanceof Error ? error.message : 'errore sconosciuto'}`)
    }
  }

  return { created, alreadyPresent, failures }
}

function App() {
  const [theme, setTheme] = useState<Theme>(() => {
    try { return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light' } catch { return 'light' }
  })
  const [profile, setProfile] = useState<UserProfile>(readProfile)
  const [activePage, setActivePage] = useState<Page>('overview')
  const [documents, setDocuments] = useState<StoredDocument[]>([])
  const [documentsLoading, setDocumentsLoading] = useState(true)
  const [documentsSaving, setDocumentsSaving] = useState(false)
  const [documentsError, setDocumentsError] = useState<string | null>(null)
  const [readingPdfId, setReadingPdfId] = useState<string | null>(null)
  const [pdfPreview, setPdfPreview] = useState<PdfPreview | null>(null)
  const [savingAnalysis, setSavingAnalysis] = useState(false)
  const [batchRunning, setBatchRunning] = useState(false)
  const [batchProgress, setBatchProgress] = useState<BatchProgress | null>(null)
  const [batchErrors, setBatchErrors] = useState<string[]>([])
  const [googleCalendarSyncing, setGoogleCalendarSyncing] = useState(false)
  const [googleCalendarMessage, setGoogleCalendarMessage] = useState<string | null>(null)
  const googleAccessTokenRef = useRef<string | null>(null)
  const googleAccessTokenExpiresAtRef = useRef(0)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try { localStorage.setItem(THEME_KEY, theme) } catch { /* Preferenza locale non disponibile. */ }
  }, [theme])

  useEffect(() => {
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(profile)) } catch { /* Profilo non persistibile. */ }
  }, [profile])

  useEffect(() => {
    let cancelled = false
    async function loadDocuments() {
      try {
        const saved = await getDocuments()
        if (!cancelled) setDocuments(saved)
      } catch (error) {
        console.error('Errore durante il caricamento dell’archivio:', error)
        if (!cancelled) setDocumentsError('Impossibile leggere l’archivio locale del browser.')
      } finally {
        if (!cancelled) setDocumentsLoading(false)
      }
    }
    void loadDocuments()
    return () => { cancelled = true }
  }, [])

  const relevantDocuments = useMemo(
    () => documents.filter((document) => document.analysis && isRelevantToProfile(document.analysis, profile)),
    [documents, profile],
  )
  const calendarEntries = useMemo(() => getCalendarEntries(documents, profile), [documents, profile])

  async function handleAddToGoogleCalendar() {
    if (googleCalendarSyncing || calendarEntries.length === 0) return

    setGoogleCalendarSyncing(true)
    setGoogleCalendarMessage('Connessione a Google Calendar…')

    try {
      let accessToken = googleAccessTokenRef.current
      const tokenIsUsable = accessToken && googleAccessTokenExpiresAtRef.current > Date.now() + 60_000

      if (!tokenIsUsable) {
        const grant = await requestGoogleCalendarToken()
        accessToken = grant.accessToken
        googleAccessTokenRef.current = grant.accessToken
        googleAccessTokenExpiresAtRef.current = grant.expiresAt
      }

      if (!accessToken) throw new Error('Google non ha restituito un token valido.')

      const result = await syncEntriesToGoogleCalendar(calendarEntries, accessToken)
      if (result.failures.length > 0) {
        const summary = `${result.created} eventi aggiunti, ${result.alreadyPresent} già presenti, ${result.failures.length} non aggiunti.`
        setGoogleCalendarMessage(`${summary} Dettagli: ${result.failures.slice(0, 2).join(' · ')}`)
      } else {
        setGoogleCalendarMessage(
          result.created > 0
            ? `${result.created} ${result.created === 1 ? 'evento aggiunto' : 'eventi aggiunti'} a Google Calendar${result.alreadyPresent ? `; ${result.alreadyPresent} già presenti` : ''}. La sincronizzazione automatica è attiva per questa sessione.`
            : `Tutti gli ${result.alreadyPresent} eventi erano già presenti in Google Calendar. La sincronizzazione automatica è attiva per questa sessione.`,
        )
      }
    } catch (error) {
      console.error('Errore durante l’aggiunta a Google Calendar:', error)
      if (error instanceof Error && error.message === 'GOOGLE_ACCESS_TOKEN_EXPIRED') {
        googleAccessTokenRef.current = null
        googleAccessTokenExpiresAtRef.current = 0
        setGoogleCalendarMessage('La sessione Google è scaduta. Premi nuovamente il pulsante per autorizzare la sincronizzazione.')
      } else {
        setGoogleCalendarMessage(
          error instanceof Error
            ? `Non è stato possibile collegarsi a Google Calendar: ${error.message}`
            : 'Non è stato possibile collegarsi a Google Calendar. Riprova.',
        )
      }
    } finally {
      setGoogleCalendarSyncing(false)
    }
  }

  async function autoSyncGoogleEntries(entries: CalendarEntry[]) {
    if (entries.length === 0) return

    const accessToken = googleAccessTokenRef.current
    const tokenIsUsable = accessToken && googleAccessTokenExpiresAtRef.current > Date.now() + 60_000

    // Non apriamo popup OAuth in background: il browser lo bloccherebbe.
    // La prima autorizzazione va fatta con il pulsante nella pagina Calendario.
    if (!tokenIsUsable || !accessToken) {
      setGoogleCalendarMessage('Evento salvato nel calendario di Belluzzi Agenda. Per attivare la sincronizzazione automatica su Google, autorizza Google dal pulsante nella pagina Calendario.')
      return
    }

    try {
      const result = await syncEntriesToGoogleCalendar(entries, accessToken)
      if (result.failures.length > 0) {
        setGoogleCalendarMessage(`Sincronizzazione Google parziale: ${result.created} aggiunti, ${result.alreadyPresent} già presenti, ${result.failures.length} errori.`)
      } else {
        setGoogleCalendarMessage(
          result.created > 0
            ? `${result.created} nuovo ${result.created === 1 ? 'evento sincronizzato' : 'eventi sincronizzati'} automaticamente con Google Calendar${result.alreadyPresent ? `; ${result.alreadyPresent} già presenti` : ''}.`
            : `L'evento era già presente in Google Calendar. Nessun duplicato creato.`,
        )
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'GOOGLE_ACCESS_TOKEN_EXPIRED') {
        googleAccessTokenRef.current = null
        googleAccessTokenExpiresAtRef.current = 0
setGoogleCalendarMessage("L'autorizzazione Google è scaduta. Premi il pulsante nella pagina Calendario per riattivare la sincronizzazione automatica.")
      } else {
        console.error('Errore durante la sincronizzazione automatica Google:', error)
        setGoogleCalendarMessage('Evento salvato nel calendario del sito, ma la sincronizzazione Google non è riuscita. Riprova dal pulsante nella pagina Calendario.')
      }
    }
  }

  async function handleFilesSelected(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (files.length === 0) return
    setDocumentsSaving(true)
    setDocumentsError(null)
    try {
      const saved = await saveDocuments(files)
      setDocuments((current) => [...saved, ...current].sort((a, b) => b.addedAt - a.addedAt))
      const duplicates = files.length - saved.length
      setDocumentsError(
        duplicates > 0
          ? `${duplicates} ${duplicates === 1 ? 'file era' : 'file erano'} già presenti nell’archivio e ${duplicates === 1 ? 'è stato ignorato' : 'sono stati ignorati'}.`
          : null,
      )
    } catch (error) {
      console.error('Errore durante il salvataggio:', error)
      setDocumentsError('Non è stato possibile salvare i documenti. Controlla lo spazio disponibile nel browser.')
    } finally { setDocumentsSaving(false) }
  }

  async function handleRemoveDocument(id: string) {
    setDocumentsError(null)
    try {
      await deleteDocument(id)
      setDocuments((current) => current.filter((document) => document.id !== id))
      if (pdfPreview?.documentId === id) setPdfPreview(null)
    } catch (error) {
      console.error('Errore durante l’eliminazione:', error)
      setDocumentsError('Non è stato possibile eliminare il documento.')
    }
  }

  async function handleReadDocument(id: string) {
    if (readingPdfId !== null || batchRunning) return
    setDocumentsError(null)
    setReadingPdfId(id)
    try {
      const stored = await getDocument(id)
      if (!stored) throw new Error('Documento non trovato nell’archivio locale.')

      let result: PdfTextResult
      let analysis: CircularAnalysis
      let previewStatus: StoredDocument['analysisStatus'] = stored.analysisStatus ?? 'analyzed'
      if (stored.extractedText !== undefined && stored.analysis) {
        result = { text: stored.extractedText, pageCount: stored.pageCount ?? 0, ocrUsed: stored.ocrUsed ?? false }
        analysis = stored.analysis
      } else {
        result = await extractPdfText(stored.blob)
        analysis = analyzeCircular(result.text)
        previewStatus = 'analyzed'
        await updateDocument(id, {
          extractedText: result.text,
          pageCount: result.pageCount,
          ocrUsed: result.ocrUsed,
          analysis,
          analysisStatus: 'analyzed',
          analyzedAt: Date.now(),
          analysisError: undefined,
        })
        setDocuments((current) => current.map((document) => document.id === id ? {
          ...document,
          extractedText: result.text,
          pageCount: result.pageCount,
          ocrUsed: result.ocrUsed,
          analysis,
          analysisStatus: 'analyzed',
          analyzedAt: Date.now(),
        } : document))
      }
      setPdfPreview({ documentId: id, name: stored.name, ...result, analysis, status: previewStatus })
    } catch (error) {
      console.error('Errore durante la lettura del documento:', error)
      const message = error instanceof Error ? error.message : 'Errore sconosciuto'
      setDocumentsError(`Impossibile analizzare il PDF: ${message}`)
    } finally { setReadingPdfId(null) }
  }

  async function handleReviewDocument(id: string) {
    if (readingPdfId !== null || batchRunning) return
    const stored = await getDocument(id)
    if (!stored || !stored.analysis) {
      await handleReadDocument(id)
      return
    }
    setPdfPreview({
      documentId: id,
      name: stored.name,
      text: stored.extractedText ?? '',
      pageCount: stored.pageCount ?? 0,
      ocrUsed: stored.ocrUsed ?? false,
      analysis: stored.analysis,
      status: stored.analysisStatus ?? 'analyzed',
    })
  }

  async function handleSaveAnalysis(analysis: CircularAnalysis, confirm: boolean) {
    if (!pdfPreview) return
    if (confirm && analysis.event && !analysis.event.date) {
      setDocumentsError('Inserisci la data dell’evento prima di confermare.')
      return
    }
    setSavingAnalysis(true)
    try {
      const updated = await updateDocument(pdfPreview.documentId, {
        analysis,
        analysisStatus: confirm ? 'confirmed' : 'analyzed',
        confirmedAt: confirm ? Date.now() : undefined,
      })
      setDocuments((current) => current.map((document) => document.id === updated.id ? updated : document))
      if (confirm && analysis.event) {
        const entriesToSync = getCalendarEntries([updated], profile)
        if (entriesToSync.length > 0) void autoSyncGoogleEntries(entriesToSync)
      }
      setPdfPreview(null)
      setDocumentsError(null)
    } catch (error) {
      console.error('Errore durante il salvataggio dell’analisi:', error)
      setDocumentsError('Non è stato possibile salvare la revisione. Riprova.')
    } finally { setSavingAnalysis(false) }
  }

  async function handleAnalyzeAll() {
    if (batchRunning) return
    const pdfDocuments = documents.filter(isPdfDocument).filter((document) =>
      document.analysisStatus !== 'confirmed' ||
      (document.analysis?.affectsWholeSchool && document.analysis.category === 'communication')
    )
    if (pdfDocuments.length === 0) {
      setBatchErrors(['Non ci sono PDF da analizzare: tutti i PDF presenti risultano già confermati oppure non sono stati caricati.'])
      return
    }

    setBatchRunning(true)
    setBatchErrors([])
    setDocumentsError(null)
    setBatchProgress({ current: 0, total: pdfDocuments.length, fileName: '', status: 'Preparazione analisi...', percent: 0 })
    const failures: string[] = []

    for (let index = 0; index < pdfDocuments.length; index += 1) {
      const listedDocument = pdfDocuments[index]
      if (!listedDocument) continue
      setBatchProgress({ current: index + 1, total: pdfDocuments.length, fileName: listedDocument.name, status: 'Apertura documento...', percent: Math.round((index / pdfDocuments.length) * 100) })

      try {
        const stored = await getDocument(listedDocument.id)
        if (!stored) throw new Error('Documento non trovato nell’archivio.')

        let text = stored.extractedText
        let pageCount = stored.pageCount ?? 0
        let ocrUsed = stored.ocrUsed ?? false

        if (text === undefined) {
          const result = await extractPdfText(stored.blob, (progress: PdfReadProgress) => {
            const pageFraction = progress.pageCount > 0
              ? Math.max(0, (progress.pageNumber - 1 + progress.progress) / progress.pageCount)
              : 0
            const overall = ((index + pageFraction) / pdfDocuments.length) * 100
            setBatchProgress({
              current: index + 1,
              total: pdfDocuments.length,
              fileName: listedDocument.name,
              status: progress.status,
              percent: Math.min(99, Math.round(overall)),
            })
          })
          text = result.text
          pageCount = result.pageCount
          ocrUsed = result.ocrUsed
        }

        const analysis = analyzeCircular(text)
        const autoConfirmed = canAutomaticallyConfirm(analysis, profile)
        const analyzedAt = Date.now()
        const updated = await updateDocument(stored.id, {
          extractedText: text,
          pageCount,
          ocrUsed,
          analysis,
          analysisStatus: autoConfirmed ? 'confirmed' : 'analyzed',
          analyzedAt,
          confirmedAt: autoConfirmed ? analyzedAt : undefined,
          analysisError: undefined,
        })
        setDocuments((current) => current.map((document) => document.id === updated.id ? updated : document))
        if (autoConfirmed && analysis.event) {
          const entriesToSync = getCalendarEntries([updated], profile)
          if (entriesToSync.length > 0) await autoSyncGoogleEntries(entriesToSync)
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Errore sconosciuto'
        failures.push(`${listedDocument.name}: ${message}`)
        try { await updateDocument(listedDocument.id, { analysisError: message }) } catch { /* Mantieni l'errore nel riepilogo. */ }
      }

      setBatchProgress({
        current: index + 1,
        total: pdfDocuments.length,
        fileName: listedDocument.name,
        status: failures.length ? `${index + 1} di ${pdfDocuments.length} completati, ${failures.length} errori` : `${index + 1} di ${pdfDocuments.length} completati`,
        percent: Math.round(((index + 1) / pdfDocuments.length) * 100),
      })
    }

    setBatchErrors(failures)
    setBatchRunning(false)
    setBatchProgress((current) => current ? { ...current, status: failures.length ? 'Analisi terminata con alcuni errori.' : 'Analisi completata. Controlla i risultati nella sezione “Per me”.', percent: 100 } : null)
  }

  function handleSaveProfile(nextProfile: UserProfile) {
    setProfile(nextProfile)
  }

  const activeNavigation = navigation.find((item) => item.id === activePage)
  const pageTitle = activeNavigation?.label ?? 'Impostazioni'

  return (
    <div className="app-shell">
      <Sidebar activePage={activePage} onNavigate={setActivePage} profile={profile} />
      <div className="main-area">
        <header className="topbar">
          <div className="topbar-context"><span className="school-name">BELLUZZI DA VINCI</span><span className="topbar-divider">/</span><span>{pageTitle}</span></div>
          <div className="topbar-actions">
            <button type="button" className="theme-toggle" onClick={() => setTheme((current) => current === 'light' ? 'dark' : 'light')} aria-label={theme === 'light' ? 'Attiva tema scuro' : 'Attiva tema chiaro'}>{theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}</button>
            <div className="topbar-profile"><div className="profile-avatar small">{profile.role === 'student' ? 'S' : 'D'}</div><div className="topbar-profile-text"><strong>{profile.role === 'student' ? 'Studente' : 'Docente'}</strong><span>{profile.role === 'student' ? profile.studentClass || 'Classe da impostare' : profile.teacherClasses.join(', ') || 'Classi da impostare'}</span></div></div>
          </div>
        </header>

        {activePage === 'overview' && <OverviewPage profile={profile} documents={documents} events={calendarEntries} onNavigate={setActivePage} onReviewDocument={(id) => void handleReviewDocument(id)} />}
        {activePage === 'relevant' && <RelevantPage documents={relevantDocuments} profile={profile} onReview={(id) => void handleReviewDocument(id)} />}
        {activePage === 'calendar' && <CalendarPage entries={calendarEntries} onReview={(id) => void handleReviewDocument(id)} onAddToGoogleCalendar={() => void handleAddToGoogleCalendar()} googleCalendarSyncing={googleCalendarSyncing} googleCalendarMessage={googleCalendarMessage} />}
        {activePage === 'circulars' && <CircularsPage documents={documents} isLoading={documentsLoading} isSaving={documentsSaving} error={documentsError} onFilesSelected={handleFilesSelected} onRemoveDocument={handleRemoveDocument} onReadDocument={handleReadDocument} readingDocumentId={readingPdfId} onAnalyzeAll={() => void handleAnalyzeAll()} batchProgress={batchProgress} batchRunning={batchRunning} batchErrors={batchErrors} />}
        {activePage === 'archive' && <ArchivePage documents={documents} isLoading={documentsLoading} onRemoveDocument={handleRemoveDocument} onReadDocument={handleReadDocument} readingDocumentId={readingPdfId} />}
        {activePage === 'settings' && <SettingsPage theme={theme} onThemeChange={setTheme} profile={profile} onSaveProfile={handleSaveProfile} />}
      </div>
      <MobileNavigation activePage={activePage} onNavigate={setActivePage} />
      {pdfPreview && <PdfPreviewModal preview={pdfPreview} onClose={() => setPdfPreview(null)} onSave={handleSaveAnalysis} saving={savingAnalysis} />}
    </div>
  )
}

export default App
