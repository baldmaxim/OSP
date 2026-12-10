// Вкладка «ГПР»: окно правки, открытое обработчиком из editing (GprWorkspace). win = { kind, ... }: 'upload' (график или новая редакция), 'revise'
// (сроки по ДС), 'sheets' (документ листов), 'delete' (удалить график); договоры подряда — 'contract' и 'contract-delete'. После записи окно остаётся
// на экране с результатом, а вкладка читает данные заново (ctx.reload).
import { Suspense, lazy } from 'react'
import { deleteContract, deleteGraph } from '../../services/gpr'
import GprConfirmDialog from './GprConfirmDialog'
import GprContractDialog from './GprContractDialog'
import GprReviseDialog from './GprReviseDialog'
import GprSheetSourceDialog from './GprSheetSourceDialog'
import { contractorNameOf } from './gprModel'
import { contractTitle } from './gprView'

// Окно загрузки тянет разбор файлов (xlsx): грузится при открытии окна, а не вместе с вкладкой.
const GprUploadDialog = lazy(() => import('./GprUploadDialog'))

export default function GprEditHost({ win, onClose, ctx }) {
  const { objectId, objectName, active, data, revisions, reload, onDocumentsChanged } = ctx
  // Правка идёт по действующей редакции: строки — только если вкладка показывает именно её.
  const rows = data && active && data.revisionId === active.id ? data.rows : []
  const written = () => { reload() }
  if (win.kind === 'upload') {
    return <Suspense fallback={null}><GprUploadDialog objectId={objectId} objectName={objectName} active={active} rows={rows} onClose={onClose} onWritten={written} onDocumentsChanged={onDocumentsChanged} /></Suspense>
  }
  if (!active) return null
  if (win.kind === 'revise') return <GprReviseDialog objectId={objectId} active={active} rows={rows} onClose={onClose} onWritten={written} onDocumentsChanged={onDocumentsChanged} />
  if (win.kind === 'sheets') return <GprSheetSourceDialog objectId={objectId} active={active} rows={rows} revisions={revisions} onClose={onClose} onWritten={written} onDocumentsChanged={onDocumentsChanged} />
  // Договор ГПР — по id из текущих данных (row_version свежий: окно могло открыться до перечитывания).
  const gprContract = win.contractId ? (data?.contracts || []).find((c) => c.id === win.contractId) || null : null
  if (win.kind === 'contract') {
    return <GprContractDialog objectId={objectId} rows={rows} contracts={data?.contracts || []} contractId={win.contractId || null} preset={win.preset || null} onClose={onClose} onWritten={written} onStale={written} />
  }
  if (win.kind === 'contract-delete') {
    if (!gprContract) return null
    return (
      <GprConfirmDialog
        title="Удалить договор подряда"
        confirmLabel="Удалить договор"
        onClose={onClose}
        onConfirm={() => deleteContract({ id: gprContract.id, expectedVersion: gprContract.row_version })}
        onDone={() => { onClose(); reload() }}
      >
        <p><b>{contractTitle(gprContract)}</b> · {contractorNameOf(gprContract) || 'подрядчик не указан'} будет удалён из графика вместе с этапами ({gprContract.stages.length}).</p>
        <p className="gpr-muted">Договор в реестре не удаляется.</p>
      </GprConfirmDialog>
    )
  }
  if (win.kind === 'delete') {
    const contracts = data?.contracts?.length || 0
    return (
      <GprConfirmDialog
        title="Удалить график"
        confirmLabel="Удалить график"
        onClose={onClose}
        onConfirm={() => deleteGraph({ objectId, expectedRevision: active.id })}
        onDone={() => { onClose(); reload() }}
      >
        <p>Будет удалён весь график ДГП этого объекта: редакций — <b>{revisions.length}</b>, договоров подряда с этапами — <b>{contracts}</b>. Это действие нельзя отменить.</p>
        <p className="gpr-muted">Документы карточки, файлы и договоры реестра не удаляются.</p>
      </GprConfirmDialog>
    )
  }
  return null
}
