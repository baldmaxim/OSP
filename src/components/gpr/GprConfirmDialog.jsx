// Вкладка «ГПР»: подтверждение необратимого действия («Удалить график», «Удалить договор»). Запрос уходит один раз: кнопки на его время отключены;
// отказ базы показывается в окне текстом, окно остаётся открытым.
import { useRef, useState } from 'react'
import { gprErrorText } from '../../services/gpr'
import GprModal from './GprModal'

export default function GprConfirmDialog({ title, children, confirmLabel, onConfirm, onClose, onDone }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const run = async () => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      await onConfirm()
      onDone?.()
    } catch (e) {
      setError(gprErrorText(e))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <GprModal
      title={title}
      onClose={onClose}
      busy={busy}
      closeLabel="Отмена"
      footer={<button type="button" className="gpr-btn gpr-btn--danger" disabled={busy} onClick={run}>{busy ? 'Выполняем…' : confirmLabel}</button>}
    >
      {children}
      {error && <p className="gpr-error" role="alert" data-error="1">{error}</p>}
    </GprModal>
  )
}
