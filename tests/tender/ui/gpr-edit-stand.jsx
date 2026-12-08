// Стенд кнопок правки вкладки «ГПР» (route=/stand/gpr&gpr=sample|empty|history, данные — gpr-stand.js). Настоящая карточка объекта обработчиков
// не передаёт (окна правки — этап 3в), поэтому здесь GprWorkspace получает заглушки: каждый вызов записывается в window.__gprCalls
// ({ name, arg }), где arg — id договора ГПР или ключ строки. С правом «Объекты» кнопки есть и вызывают заглушку, с noEdit=objects — нет.
import '../../../src/pages/ObjectDetailPage.css'
import GprWorkspace from '../../../src/components/gpr/GprWorkspace'

const calls = (window.__gprCalls = [])
const rec = (name) => (arg) => { calls.push({ name, arg: arg?.id ?? arg?.row?.row_key ?? null }) }
const editing = Object.fromEntries(
  ['onAddGraph', 'onAddContract', 'onEditContract', 'onDeleteContract', 'onAddStage', 'onReviseDates', 'onNewRevision', 'onChangeSheetSource', 'onDeleteGraph']
    .map((name) => [name, rec(name)]),
)

export default function GprEditStand() {
  return (
    <div className="object-detail-page" style={{ padding: '1rem' }}>
      <div className="tab-content gpr-content">
        <GprWorkspace objectId="obj-gpr" objectName="ЖК Пример, корпус 1" editing={editing} />
      </div>
    </div>
  )
}
