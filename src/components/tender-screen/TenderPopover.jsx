import { useEffect, useRef } from 'react'

// Окошко под строкой кнопок («Сводная КП», «Итоговый документ»): не модальное, открывается под кнопкой-якорем.
// Esc закрывает и возвращает фокус на якорь; щелчок вне окошка и вне якоря закрывает без возврата фокуса (человек уже
// щёлкнул в другое место). Одновременно открыто одно окошко — за этим следит родитель (open у каждого свой).
// anchorRef — кнопка, открывшая окошко; её aria-controls указывает на id.
// onClose({ returnFocus }) может отказать в закрытии, вернув false (идёт запись или загрузка — ответ нельзя потерять): тогда
// окошко остаётся, а фокус на якорь не переносится. Любой другой результат (в том числе undefined) — окошко закрыто.
export default function TenderPopover({ id, open, onClose, anchorRef, label, className = '', children }) {
  const boxRef = useRef(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      if (onCloseRef.current({ returnFocus: true }) === false) return
      anchorRef?.current?.focus()
    }
    const onDown = (e) => {
      if (boxRef.current?.contains(e.target) || anchorRef?.current?.contains(e.target)) return
      onCloseRef.current({ returnFocus: false })
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  }, [open, anchorRef])

  if (!open) return null
  return (
    <div ref={boxRef} id={id} className={`tsc-pop ${className}`.trim()} role="group" aria-label={label}>
      {children}
    </div>
  )
}
