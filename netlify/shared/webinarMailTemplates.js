// webinarMailTemplates.js — reads the HTML templates of a slot from webinar-mails/<slot>/*.html.
// In a deployed function the files are shipped through `included_files` in netlify.toml.

import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function roots() {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return [process.cwd(), path.resolve(here, '..', '..'), process.env.LAMBDA_TASK_ROOT].filter(Boolean)
}

/** [{ file, html }] sorted by file name; throws when the folder cannot be found anywhere. */
export async function loadTemplates(dir) {
  let lastError = null
  for (const root of roots()) {
    const full = path.join(root, dir)
    try {
      const names = (await readdir(full)).filter((n) => n.toLowerCase().endsWith('.html')).sort()
      return await Promise.all(names.map(async (file) => ({ file, html: await readFile(path.join(full, file), 'utf8') })))
    } catch (e) {
      lastError = e
    }
  }
  throw new Error(`Nie znaleziono folderu szablonów ${dir}: ${lastError?.code ?? lastError?.message}`)
}

const escapeTitle = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * Templates with their subject overrides applied: the <title> (= the subject) is replaced in memory, the file on disk is
 * untouched. overrides: { [file]: { subject } | string }.
 */
export function applySubjectOverrides(templates, overrides = {}) {
  return templates.map((t) => {
    const o = overrides?.[t.file]
    const subject = typeof o === 'string' ? o : o?.subject
    if (!subject) return t
    return { ...t, html: t.html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeTitle(subject)}</title>`), subjectOverride: subject }
  })
}

/** loadTemplates for one slot dir, with the store's subject overrides applied (overrides unreadable → plain templates). */
export async function loadTemplatesWithOverrides(dir, store) {
  const templates = await loadTemplates(dir)
  let overrides = {}
  try { overrides = store?.getSubjectOverrides ? await store.getSubjectOverrides() : {} } catch { /* plain templates */ }
  return applySubjectOverrides(templates, overrides)
}
