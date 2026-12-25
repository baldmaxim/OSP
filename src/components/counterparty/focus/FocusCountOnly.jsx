// Вкладка раздела, от которого в выгрузке есть только количество: число и ссылка на компанию в Контур.Фокусе.
import { Notice } from '../../../shared/ui/notice'
import { IconArrowUpRight, IconFile } from '../../icons/ActionIcons'
import { FocusCard } from './FocusFields'
import { formatAmount } from './focusDetailsModel.js'
import { focusCompanyUrl } from './focusSectionsModel.js'

export default function FocusCountOnly({ title, count, inn }) {
  const url = focusCompanyUrl(inn)
  return (
    <FocusCard title={title}>
      <div className="cpf-only-count">
        <span className="cpf-big">{formatAmount(count)}</span>
        <Notice icon={<IconFile />}>В выгрузке реестра только количество. Записи смотрите в Фокусе.</Notice>
        {url && (
          <a className="btn-secondary cpf-focus-link" href={url} target="_blank" rel="noopener noreferrer">
            <IconArrowUpRight /> Открыть в Фокусе
          </a>
        )}
      </div>
    </FocusCard>
  )
}
