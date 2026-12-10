export type CircularCategory =
  | 'schedule_change'
  | 'event'
  | 'communication'
  | 'unknown'

export type CircularScope =
  | 'specific_classes'
  | 'school_wide'
  | 'unspecified'

export interface CircularEvent {
  title: string
  date: string
  startTime: string | null
  endTime: string | null
  location: string | null
}

export interface CircularAnalysis {
  number: string | null
  publicationDate: string | null
  subject: string | null
  category: CircularCategory
  recipients: string[]
  classes: string[]
  scope: CircularScope
  effectiveDate: string | null
  event: CircularEvent | null
  warnings: string[]
  /** Avviso che riguarda l’intera comunità scolastica (es. sciopero del comparto Scuola). */
  affectsWholeSchool?: boolean
}

const MONTHS: Record<string, string> = {
  gennaio: '01',
  febbraio: '02',
  marzo: '03',
  aprile: '04',
  maggio: '05',
  giugno: '06',
  luglio: '07',
  agosto: '08',
  settembre: '09',
  ottobre: '10',
  novembre: '11',
  dicembre: '12',
}

const MONTH_PATTERN =
  '(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)'

const WEEKDAY_PATTERN =
  '(?:lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica)'

const DATE_PATTERN =
  String.raw`(?:\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4}|\d{1,2}\s+${MONTH_PATTERN}(?:\s+\d{4})?)`

function validateDate(
  year: number,
  month: number,
  day: number,
): string | null {
  const date = new Date(Date.UTC(year, month - 1, day))

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }

  return [
    String(year).padStart(4, '0'),
    String(month).padStart(2, '0'),
    String(day).padStart(2, '0'),
  ].join('-')
}

/** Converte una data italiana in YYYY-MM-DD. */
function toISODate(value: string, referenceYear?: number): string | null {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[.,;:]+$/, '')

  const numeric = cleaned.match(
    /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/,
  )

  if (numeric) {
    return validateDate(
      Number(numeric[3]),
      Number(numeric[2]),
      Number(numeric[1]),
    )
  }

  const textual = cleaned.match(
    new RegExp(`^(\\d{1,2})\\s+(${MONTH_PATTERN})(?:\\s+(\\d{4}))?$`, 'i'),
  )

  if (textual) {
    const year = textual[3] ? Number(textual[3]) : referenceYear
    if (!year) return null

    return validateDate(
      year,
      Number(MONTHS[textual[2].toLowerCase()]),
      Number(textual[1]),
    )
  }

  return null
}

function extractPublicationDate(text: string): string | null {
  const match = text.match(
    /\b[A-Za-zÀ-ÿ'’ ]{2,35},\s*(\d{1,2}[./-]\d{1,2}[./-]\d{4})\b/i,
  )

  return match?.[1] ? toISODate(match[1]) : null
}

function extractSubject(text: string): string | null {
  // Prima prova: oggetto su una riga separata, come nei PDF digitali.
  const lineMatch = text.match(/^\s*OGGETTO\s*:\s*([^\r\n]+)/im)
  if (lineMatch?.[1]) {
    return lineMatch[1].trim().replace(/[_\s]+$/g, '').replace(/_/g, ' ')
  }

  // Fallback: testo OCR che può avere unito più righe.
  const normalized = text.replace(/\s+/g, ' ')
  const inlineMatch = normalized.match(
    /\bOGGETTO\s*:\s*(.{3,180}?)(?=\s+(?:Si comunica|Si informa|Per opportuna|Per conoscenza|IL DIRIGENTE|La presente|Gli studenti|Le studentesse)\b|$)/i,
  )

  return inlineMatch?.[1]?.trim().replace(/_/g, ' ') ?? null
}

function extractRecipients(text: string): string[] {
  const recipients: string[] = []

  const rules: Array<[RegExp, string]> = [
    [
      /\b(?:alle alunne e agli alunni|alle studentesse e agli studenti|agli studenti|alle studentesse|agli alunni|a tutti gli studenti|a tutte le studentesse e a tutti gli studenti)\b/i,
      'Studenti',
    ],
    [
      /\b(?:a tutti i docenti|ai docenti|alle docenti|ai professori|alle professoresse)\b/i,
      'Docenti',
    ],
    [
      /\b(?:genitori|tutori|affidatari|famiglie)\b/i,
      'Famiglie',
    ],
    [
      /\b(?:a tutte le classi|tutte le classi)\b/i,
      'Tutte le classi',
    ],
  ]

  for (const [pattern, label] of rules) {
    if (pattern.test(text) && !recipients.includes(label)) {
      recipients.push(label)
    }
  }

  return recipients
}

function detectWholeSchoolImpact(text: string, subject: string | null): boolean {
  const content = `${subject ?? ''} ${text}`.toLowerCase()

  const isStrike = /\b(?:scioper[oi]|astensione\s+dal\s+lavoro)\b/i.test(content)
  const schoolStrikeContext = /\b(?:istruzione\s+e\s+ricerca|settore\s+["“']?\s*scuola|servizio\s+pubblico\s+essenziale\s+["“']?\s*istruzione|personale\s+(?:del\s+)?comparto|personale\s+(?:docente|docenti|ata|scolastico))\b/i.test(content)

  const schoolClosure =
    /\b(?:sospensione|interruzione)\s+(?:delle\s+)?(?:lezioni|attivit[aà]\s+didattiche|attivit[aà]\s+scolastiche)\b/i.test(content) ||
    /\b(?:lezioni|attivit[aà]\s+didattiche|attivit[aà]\s+scolastiche)\s+(?:sono\s+)?(?:sospese|sospesi|interrotte)\b/i.test(content) ||
    /\b(?:chiusura|chiuso|chiusa)\s+(?:dell['’]?istituto|della\s+scuola|istituto\s+scolastico)\b/i.test(content)

  return (isStrike && schoolStrikeContext) || schoolClosure
}

/**
 * Riconosce classi come 1F, 2A, 5I e gruppi abbreviati come 1 I/N o 3 A/K.
 * In quest'ultimo caso espande il gruppo in 1I + 1N oppure 3A + 3K.
 */
function extractClasses(text: string): string[] {
  const found = new Set<string>()

  // L'OCR legge spesso la "I" come "1" o "|": "1 1/N" -> "1I/N".
  // Si applica solo quando dopo c'è una barra seguita da una lettera.
  const cleaned = text.replace(
    /(?<![A-Z0-9])([1-5])\s+[1|]\s*(?=\/\s*[A-Z])/gi,
    '$1I',
  )

  const classPattern =
    /(?:^|[^A-Z0-9])([1-5])\s*([A-Z])(?:\s*\/\s*([A-Z]))?(?=$|[^A-Z0-9])/gi

  for (const match of cleaned.matchAll(classPattern)) {
    const year = match[1]
    const firstLetter = match[2]?.toUpperCase()
    const secondLetter = match[3]?.toUpperCase()

    if (year && firstLetter) found.add(`${year}${firstLetter}`)
    if (year && secondLetter) found.add(`${year}${secondLetter}`)
  }

  return [...found]
}

function extractEffectiveDate(
  text: string,
  referenceYear?: number,
): string | null {
  const match = text.match(
    new RegExp(
      String.raw`(?:a far data dal|a partire dal|con decorrenza dal|a decorrere dal|con effetto dal)\s+(${DATE_PATTERN})`,
      'i',
    ),
  )

  return match?.[1] ? toISODate(match[1], referenceYear) : null
}

function extractEventDate(
  text: string,
  referenceYear?: number,
): { date: string | null; inferredYear: boolean; weekdayVerified: boolean; weekdayMismatch: boolean } {
  const patterns: Array<{ regex: RegExp; dateGroup: number; weekdayGroup?: number }> = [
    {
      // Esempio: "giovedì 3 dicembre".
      regex: new RegExp(
        String.raw`\b(${WEEKDAY_PATTERN})\s+(\d{1,2}\s+${MONTH_PATTERN}(?:\s+\d{4})?)\b`,
        'i',
      ),
      dateGroup: 2,
      weekdayGroup: 1,
    },
    {
      // Esempi: "il giorno 15 gennaio 2027", "si terrà il 15/01/2027".
      regex: new RegExp(
        String.raw`(?:il giorno|giorno|si terrà|si svolgerà|avrà luogo|è previsto per|è prevista per|convocato per|convocata per)\s+(?:il\s+)?(${DATE_PATTERN})`,
        'i',
      ),
      dateGroup: 1,
    },
    {
      // Esempio: "si comunica che giovedì 3 dicembre".
      regex: new RegExp(
        String.raw`si comunica che\s+(?:il\s+)?(?:(${WEEKDAY_PATTERN})\s+)?(${DATE_PATTERN})`,
        'i',
      ),
      dateGroup: 2,
      weekdayGroup: 1,
    },
    {
      // Esempio: "15 gennaio, dalle ore 10:00 ...".
      regex: new RegExp(
        String.raw`(${DATE_PATTERN})(?=\s*,?\s*(?:dalle\s+ore|alle\s+ore|presso\s+|si terrà|si svolgerà))`,
        'i',
      ),
      dateGroup: 1,
    },
  ]

  const weekdayIndexes: Record<string, number> = {
    domenica: 0,
    lunedì: 1,
    martedì: 2,
    mercoledì: 3,
    giovedì: 4,
    venerdì: 5,
    sabato: 6,
  }

  // Gli avvisi di sciopero spesso riportano la data nel titolo, senza una formula introduttiva.
  const allDayDatePatterns = [
    new RegExp(String.raw`\b(?:scioper(?:o|i)(?:\s+generale)?)[\s:,-]*(\d{1,2}\s+${MONTH_PATTERN}\s+\d{4})\b`, 'i'),
    new RegExp(String.raw`\b(?:intera giornata|giornata intera)[\s\S]{0,100}?\b(?:del|il|per il)\s+(${DATE_PATTERN})`, 'i'),
    new RegExp(String.raw`\b(?:chiusura|sospensione)\b[\s\S]{0,120}?\b(?:del|il|per il|prevista per)\s+(${DATE_PATTERN})`, 'i'),
  ]

  for (const pattern of allDayDatePatterns) {
    const match = text.match(pattern)
    const dateText = match?.[1]?.trim()
    if (!dateText) continue
    const date = toISODate(dateText, referenceYear)
    if (date) {
      return {
        date,
        inferredYear: !/\b\d{4}\b/.test(dateText),
        weekdayVerified: false,
        weekdayMismatch: false,
      }
    }
  }

  for (const candidate of patterns) {
    const match = text.match(candidate.regex)
    const dateText = match?.[candidate.dateGroup]?.trim()
    if (!dateText) continue

    const hasExplicitYear = /\b\d{4}\b/.test(dateText)
    const date = toISODate(dateText, referenceYear)
    if (!date) continue

    const weekdayText = candidate.weekdayGroup
      ? match?.[candidate.weekdayGroup]?.toLocaleLowerCase('it-IT')
      : undefined
    const weekdayDate = new Date(`${date}T12:00:00`)
    const weekdayVerified = Boolean(
      !hasExplicitYear &&
      weekdayText &&
      weekdayIndexes[weekdayText] === weekdayDate.getDay(),
    )
    const weekdayMismatch = Boolean(
      weekdayText &&
      weekdayIndexes[weekdayText] !== weekdayDate.getDay(),
    )

    return {
      date,
      inferredYear: !hasExplicitYear,
      weekdayVerified,
      weekdayMismatch,
    }
  }

  return { date: null, inferredYear: false, weekdayVerified: false, weekdayMismatch: false }
}
function extractTimeRange(text: string): {
  startTime: string | null
  endTime: string | null
} {
  const match = text.match(
    /\b(?:dalle\s+)?(?:ore\s+)?(\d{1,2}[:.]\d{2})\s*(?:alle|[-–—])\s*(?:ore\s+)?(\d{1,2}[:.]\d{2})\b/i,
  )

  if (!match?.[1] || !match[2]) {
    return { startTime: null, endTime: null }
  }

  const normalizeTime = (value: string): string => {
    const [hours, minutes] = value.replace('.', ':').split(':').map(Number)
    if (
      !Number.isInteger(hours) ||
      !Number.isInteger(minutes) ||
      hours < 0 || hours > 23 || minutes < 0 || minutes > 59
    ) {
      return ''
    }
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
  }

  const startTime = normalizeTime(match[1])
  const endTime = normalizeTime(match[2])

  return {
    startTime: startTime || null,
    endTime: endTime || null,
  }
}

function extractLocation(text: string): string | null {
  const patterns = [
    /\bpresso\s+(l[’']?aula\s+[^,.;\n]+?)(?=\s+(?:della sede|della scuola|secondo|dove)\b|[,.;\n]|$)/i,
    /\bpresso\s+([^,.;\n]+?)(?=\s+(?:della sede|della scuola|secondo|dove)\b|[,.;\n]|$)/i,
    /\bin\s+(aula\s+[^,.;\n]+?)(?=[,.;\n]|$)/i,
  ]

  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match?.[1]) {
      let location = match[1]
        .trim()
        .replace(/^[lL][’']/, '')
        .replace(/[“”"']/g, '')
        .trim()

      if (location.length > 80) location = location.slice(0, 80).trim()
      if (location) {
        return location.charAt(0).toUpperCase() + location.slice(1)
      }
    }
  }

  return null
}

function classifyCircular(
  text: string,
  subject: string | null,
): CircularCategory {
  const content = `${subject ?? ''} ${text}`.toLowerCase()

  const schoolStrike =
    /\b(?:scioper[oi]|astensione\s+dal\s+lavoro)\b/i.test(content) &&
    /\b(?:istruzione\s+e\s+ricerca|settore\s+["“']?\s*scuola|servizio\s+pubblico\s+essenziale\s+["“']?\s*istruzione|personale\s+(?:del\s+)?comparto|personale\s+(?:docente|docenti|ata|scolastico))\b/i.test(content)

  const schoolClosure =
    /\b(?:sospensione|interruzione)\s+(?:delle\s+)?(?:lezioni|attivit[aà]\s+didattiche|attivit[aà]\s+scolastiche)\b/i.test(content) ||
    /\b(?:lezioni|attivit[aà]\s+didattiche|attivit[aà]\s+scolastiche)\s+(?:sono\s+)?(?:sospese|sospesi|interrotte)\b/i.test(content) ||
    /\b(?:chiusura|chiuso|chiusa)\s+(?:dell['’]?istituto|della\s+scuola|istituto\s+scolastico)\b/i.test(content)

  if (schoolStrike || schoolClosure) return 'event'

  if (
    /\b(variazione dell'?orario|modifica dell'?orario|orario scolastico|orario delle classi|nuovo orario|orario delle lezioni|orario a far data|orario in vigore)\b/i.test(content)
  ) {
    return 'schedule_change'
  }

  if (
    /\b(olimpiad[ei]|prova(?:\s+preselettiva)?|assemblea|incontro|riunione|conferenza|orientamento|uscita didattica|visita guidata|seminario|manifestazione|evento|esame|gara|competizione|open\s*day|scrutini)\b/i.test(content)
  ) {
    return 'event'
  }

  if (subject || text.trim()) return 'communication'
  return 'unknown'
}

export function analyzeCircular(text: string): CircularAnalysis {
  const normalizedText = text
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim()

  const warnings: string[] = []

  const numberMatch = normalizedText.match(
    /\bCIRCOLARE\s+(?:N\.?|NUMERO)\s*(\d+)/i,
  )
  const number = numberMatch?.[1] ?? null

  const publicationDate = extractPublicationDate(normalizedText)
  const publicationYear = publicationDate
    ? Number(publicationDate.slice(0, 4))
    : undefined

  const subject = extractSubject(text)
  const recipients = extractRecipients(normalizedText)
  const classes = extractClasses(normalizedText)
  const affectsWholeSchool = detectWholeSchoolImpact(normalizedText, subject)
  const effectiveDate = extractEffectiveDate(normalizedText, publicationYear)

  const category = classifyCircular(normalizedText, subject)
  const eventDateResult = extractEventDate(normalizedText, publicationYear)
  const timeRange = extractTimeRange(normalizedText)
  const location = extractLocation(normalizedText)

  let scope: CircularScope = 'unspecified'
  if (classes.length > 0) {
    scope = 'specific_classes'
  } else if (
    affectsWholeSchool ||
    recipients.includes('Studenti') ||
    recipients.includes('Tutte le classi')
  ) {
    scope = 'school_wide'
  }

  const event: CircularEvent | null =
    category === 'event' && eventDateResult.date
      ? {
          title: subject ?? (affectsWholeSchool ? 'Avviso scolastico' : 'Impegno scolastico'),
          date: eventDateResult.date,
          startTime: timeRange.startTime,
          endTime: timeRange.endTime,
          location,
        }
      : null

  const allDaySchoolEvent = affectsWholeSchool && category === 'event'

  if (!number) warnings.push('Numero della circolare non riconosciuto.')
  if (!publicationDate) warnings.push('Data di pubblicazione non riconosciuta.')
  if (!subject) warnings.push('Oggetto della circolare non riconosciuto.')

  if (classes.length === 0 && scope === 'unspecified') {
    warnings.push('Destinatari o classi da verificare manualmente.')
  }

  if (effectiveDate && category === 'schedule_change') {
    warnings.push(
      'La data riconosciuta è una decorrenza, non un appuntamento da inserire automaticamente nel calendario.',
    )
  }

  if (category === 'event' && !eventDateResult.date) {
    warnings.push('È stato individuato un possibile evento, ma la sua data non è stata riconosciuta.')
  }

  if (eventDateResult.weekdayMismatch) {
    warnings.push('Il giorno della settimana indicato non coincide con la data riconosciuta: verificare manualmente.')
  }

  if (eventDateResult.inferredYear && !eventDateResult.weekdayVerified) {
    warnings.push(
      'L’anno della data dell’evento non era scritto nel testo ed è stato dedotto dalla data di pubblicazione; il giorno della settimana non permette di verificarlo.',
    )
  }

  if (category === 'event' && eventDateResult.date && !timeRange.startTime && !allDaySchoolEvent) {
    warnings.push('Orario dell’evento non riconosciuto: verificare manualmente.')
  }

  if (category === 'event' && eventDateResult.date && !location && !allDaySchoolEvent) {
    warnings.push('Luogo dell’evento non riconosciuto: verificare manualmente.')
  }

  return {
    number,
    publicationDate,
    subject,
    category,
    recipients,
    classes,
    scope,
    effectiveDate,
    event,
    warnings,
    affectsWholeSchool,
  }
}
