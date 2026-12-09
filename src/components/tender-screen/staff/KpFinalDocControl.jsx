import { useEffect, useRef, useState } from 'react'
import TenderPopover from '../TenderPopover'
import TenderFinalDocBlock from '../../TenderFinalDocBlock'
import { IconFile, IconChevronDown } from '../../icons/ActionIcons'
import { fetchTenderFinalDoc } from '../../../services/tenderDocs'

// «Итоговый документ · N ▾» — кнопка в строке «Сравнение КП» (2.3 экрана тендера), только у тендера со статусом «Завершен»
// (решает родитель). В окошке — TenderFinalDocBlock variant="popover": файлы и ссылки итоговой карточки, «Добавить файл», × у файла.
// N — число файлов и ссылок итоговой карточки; кнопка янтарная, когда они есть. Данные и права — прежние (одна запись tender_docs
// с is_final, общая с «Прочими документами» до «Завершен»); docs.version / docs.onChange связывают окошко и страницу.
// Какое окошко открыто, решает родитель (open / onOpenChange): одновременно открыто одно. Пока идёт загрузка файла, окошко не
// закрывается и не переключается (блок сообщает занятость через onBusyChange): иначе он размонтируется вместе с ошибкой загрузки,
// а повторное открытие позволило бы начать вторую загрузку параллельно.
export default function KpFinalDocControl({ tenderId, canEdit, docs, open, onOpenChange, onBusyChange }) {
  const anchorRef = useRef(null)
  const [count, setCount] = useState(0)
  const busyRef = useRef(onBusyChange)
  busyRef.current = onBusyChange
  useEffect(() => () => { busyRef.current?.(false) }, [])

  // Число — отдельной короткой выборкой: окошко (и его выборка) монтируется только при открытии.
  useEffect(() => {
    let alive = true
    fetchTenderFinalDoc(tenderId)
      .then((card) => { if (alive) setCount((card?.links?.length || 0) + (card?.files?.length || 0)) })
      .catch((err) => console.error('Ошибка загрузки итогового документа:', err.message))
    return () => { alive = false }
  }, [tenderId, docs.version])

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`btn-secondary tsc-kpd-btn tsc-kpd-final${count > 0 ? ' has-files' : ''}`}
        aria-expanded={open}
        aria-controls="tsc-pop-final"
        onClick={() => onOpenChange(!open)}
      >
        <IconFile size={15} /> Итоговый документ
        {count > 0 && <span className="tender-tab-count">{count}</span>}
        <IconChevronDown size={14} />
      </button>
      <TenderPopover
        id="tsc-pop-final"
        open={open}
        onClose={() => onOpenChange(false)}
        anchorRef={anchorRef}
        label="Итоговый документ"
        className="is-final"
      >
        <TenderFinalDocBlock
          variant="popover"
          tenderId={tenderId}
          canEdit={canEdit}
          version={docs.version}
          onChange={docs.onChange}
          onBusyChange={onBusyChange}
        />
      </TenderPopover>
    </>
  )
}
