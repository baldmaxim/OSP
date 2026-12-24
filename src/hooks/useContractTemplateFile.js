import { useEffect, useState } from 'react'
import { fetchContractWorksTemplate } from '../services/sectionTemplates'

// Файл «Шаблона договора подряда», если администратор его прикрепил (пакет тендера на работы, у сотрудника). enabled = false —
// не читается (тендер на материалы, шаблон ни на что не влияет). Сбой чтения не мешает экрану: шаблона просто нет.
export function useContractTemplateFile(enabled) {
  const [file, setFile] = useState(null)
  useEffect(() => {
    if (!enabled) { setFile(null); return undefined }
    let alive = true
    fetchContractWorksTemplate()
      .then((found) => { if (alive) setFile(found) })
      .catch((e) => console.warn('Шаблон договора подряда:', e?.message || e))
    return () => { alive = false }
  }, [enabled])
  return file
}
