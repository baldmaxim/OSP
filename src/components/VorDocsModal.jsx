import S3DocumentList from './S3DocumentList'
import { downloadS3File } from './FileDownload'
import { IconDownload } from './icons/ActionIcons'
import { useContractTemplateFile } from '../hooks/useContractTemplateFile'
import { useRole } from '../contexts/RoleContext'
import './S3DocumentList.css'

// Кто удаляет файл тендера — как сервер (server/osp-api/src/routes/s3Presign.js, CHANGE_RULES): правка «Тендеров» или
// «Тендеров на материалы», у ВОР и РД — ещё и правка «ВОРов и РД».
const VOR_CATEGORIES = new Set(['vor', 'vor_statement', 'rd'])

// task 393: модалка с документами тендера на общем S3-стеке (owner_type='tender').
// Категория задаётся пропом `category`: 'vor' — «ВОРы и РД» (393/396),
// 'tender_package' — «Тендерный пакет» (397). Переиспользует стили из S3DocumentList.css.
// categories — несколько категорий в одном окне ([{ category, title, versions }], по одному S3DocumentList на категорию): строка архива
// «ВОРы и РД» экрана тендера (08.12.2026) — списки РД, ВОР и прежних файлов; файлы здесь смотрят, скачивают и (по праву) удаляют,
// а загружают в подвкладке «РД» (с шифрами) и в блоке «Файлы ВОР» — поэтому загрузки в таком окне нет. Права удаления — как у
// окна одной категории. versions у категории — как у панели «ВОРов и РД»: версии файла (ведомости объёмов, миграция 20270307) —
// один файл с отметкой «Версия N», прежние раскрываются под ним; число «Документы (N)» в архиве считает так же — группами.
// Пакет тендера на работы (category="tender_package", tenderType 'main'): под списком — общий «Шаблон договора подряда», который
// администратор прикрепляет один раз в «Документах раздела»; здесь его только скачивают (файл на тендер не копируется).
function ContractTemplate({ file }) {
  const download = async () => {
    try {
      await downloadS3File(file.s3_key, file.file_name)
    } catch (e) {
      alert('Не удалось скачать файл: ' + (e?.message || e))
    }
  }
  return (
    <div className="s3-doc-template" data-contract-template>
      <div className="s3-doc-template-name">
        <span className="s3-doc-template-file">{file.file_name}</span>
        <span className="s3-doc-template-note">общий шаблон, прикрепляет администратор</span>
      </div>
      <button type="button" className="s3-doc-btn-secondary" onClick={download} aria-label={`Скачать «${file.file_name}»`}>
        <IconDownload size={14} /> Скачать
      </button>
    </div>
  )
}

// viewOnly — окно без «Загрузить»: тем, кто не правит тендер, при пустом пакете оно открывается только ради общего шаблона договора.
// Клик по подложке и Escape окно НЕ закрывают — закрытие только крестиком, чтобы
// случайный промах не прерывал загрузку документов.
export default function VorDocsModal({ tenderId, title = 'Документы ВОР и РД', category = 'vor', categories = null, tenderType, viewOnly = false, onClose, onChange }) {
  const { canEdit } = useRole()
  const template = useContractTemplateFile(!categories && category === 'tender_package' && tenderType === 'main')
  const canDeleteIn = (cat) => canEdit('tenders') || canEdit('tenders_materials') || (VOR_CATEGORIES.has(cat) && canEdit('vors'))
  const lists = categories || [{ category, title: 'Файлы' }]
  return (
    <div className="s3-doc-modal-overlay">
      <div
        className="s3-doc-modal"
        style={{ height: 'auto', maxHeight: '92vh' }}
      >
        <div className="s3-doc-modal-header">
          <span className="s3-doc-modal-title">{title}</span>
          <button type="button" className="s3-doc-modal-close" onClick={onClose} aria-label="Закрыть">✕</button>
        </div>
        <div className="s3-doc-modal-body" style={{ display: 'block', padding: '1rem', background: 'var(--bg-secondary)' }}>
          {lists.map((list) => (
            <div key={list.category} className={categories ? 's3-doc-modal-group' : undefined} style={categories ? { marginBottom: '1rem' } : undefined}>
              <S3DocumentList
                ownerType="tender"
                ownerId={tenderId}
                category={list.category}
                title={list.title}
                versions={!!list.versions}
                canDelete={canDeleteIn(list.category)}
                {...(categories || viewOnly ? { canEdit: false } : {})}
                onChange={onChange}
              />
            </div>
          ))}
          {template && <ContractTemplate file={template} />}
        </div>
      </div>
    </div>
  )
}
