import { useId } from 'react'
import { Link } from 'react-router-dom'
import { Dialog } from '../../shared/ui/dialog'
import { IconFileCheck } from '../icons/ActionIcons'
import { KpSteps } from './KpSteps'

// Окно «Как отправить КП»: те же шаги, что строкой над сводкой (KpSteps), столбцом; на телефоне — панель снизу. Открывается само,
// когда всё расценено и анкета заполнена, а КП не подтверждено, по «Инструкции» в шапке тендера и по панели телефона. Закрывается крестиком,
// «Закрыть», Escape и щелчком по подложке — ввода в нём нет.
// canConfirm — подтверждать ещё нужно и можно; confirmedText — дата подтверждения, если оно действует. anketa — часть подсказки
// про незаполненную анкету ссылкой в «Мою компанию»; skipped — что сказать о ведомостях, не вошедших в КП.
export default function KpSendDialog({
  onClose, steps, mailHref, onMail, confirmedText = '', canConfirm = false, ready = false, hint = '', anketa = null, skipped = [], confirming = false,
  onConfirm, onDownload, downloadBusy = false, downloadDisabled = false, error = '',
}) {
  const hintId = useId()
  const confirmed = !!confirmedText
  return (
    <Dialog title="Как отправить КП" onClose={onClose} dismissOnBackdrop sheet className="kp-dialog"
      footer={(
        <>
          <button type="button" className="cab-btn" onClick={onClose}>Закрыть</button>
          {confirmed && (
            <>
              <button type="button" className="cab-btn" onClick={onDownload} disabled={downloadDisabled} aria-busy={downloadBusy || undefined}>
                <IconFileCheck size={14} /> Скачать заполненное КП
              </button>
              <a className="cab-btn cab-btn-primary" href={mailHref} onClick={onMail}>Написать письмо</a>
            </>
          )}
          {canConfirm && (
            <button type="button" className="cab-btn cab-btn-primary" onClick={onConfirm} disabled={!ready || confirming}
              aria-busy={confirming || undefined} aria-describedby={hint ? hintId : undefined}>
              {confirming ? 'Подтверждаем…' : 'Подтвердить КП'}
            </button>
          )}
        </>
      )}>
      <p>КП фиксируется электронным письмом на почту тендерного отдела: скачайте заполненное КП и приложите его к письму.</p>
      <KpSteps steps={steps} column />
      <p className="kp-dlg-status" role="status">{confirmed ? `КП подтверждено ${confirmedText}.` : ''}</p>
      {skipped.map((note, i) => <p key={i} className="kp-dlg-left">{note}</p>)}
      {canConfirm && hint && (
        <p className="kp-dlg-left" id={hintId}>{anketa ? <>{anketa.before}<Link to={anketa.to}>{anketa.text}</Link></> : hint}</p>
      )}
      {error && <p className="kp-dlg-error" role="alert">{error}</p>}
    </Dialog>
  )
}
