import { useRef, useState } from 'react'
import { IconUpload } from '../../icons/ActionIcons'
import FocusImportDialog from './FocusImportDialog'

const XLSX_ACCEPT = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/**
 * Кнопка «Обновить из файла Фокуса» вкладки «Контур.Фокус»: выбор файла карточки компании (.xlsx) и окно импорта в режиме одной компании.
 * Окно читает лист «Сводка и история» файла в браузере и отказывает до отправки, если это не карточка компании или ИНН файла не совпадает с ИНН карточки;
 * иначе ход тот же, что у импорта из реестра (отправка, очередь, обработка, итог), по завершении вкладка перечитывает отчёт (focusEvents.js).
 * Кнопку показывает хозяин только при праве «Контрагенты: изменение»; сервер проверяет право сам.
 * @param {{inn: string | null | undefined}} props inn — ИНН карточки, с которым сверяется файл
 */
export default function FocusCompanyUpdate({ inn }) {
  const [file, setFile] = useState(null)
  const buttonRef = useRef(null)
  const inputRef = useRef(null)

  const onFile = (event) => {
    const picked = event.target.files?.[0]
    event.target.value = ''
    if (picked) setFile(picked)
  }

  return (
    <div className="cpf-actions">
      <button type="button" className="btn-secondary cpf-update" ref={buttonRef} onClick={() => inputRef.current?.click()} data-action="company-update">
        <IconUpload /> Обновить из файла Фокуса
      </button>
      <input ref={inputRef} type="file" accept={XLSX_ACCEPT} hidden onChange={onFile} data-focus-company-file aria-label="Файл карточки компании из Контур.Фокуса (.xlsx)" />
      {file && <FocusImportDialog company={{ inn }} initialFile={file} opener={buttonRef.current} onClose={() => setFile(null)} />}
    </div>
  )
}
