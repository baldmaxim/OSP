import IconTile from '../../../components/IconTile'
import {
  IconCalculator,
  IconDocument,
  IconPackage,
  IconShieldCheck,
} from '../../../components/icons/TenderHubIcons'
import { CountChip } from '../../../shared/ui/count-chip'
import { LinkList, LinkListItem } from '../../../shared/ui/link-list'
import { sectionChips } from '../model/hubModel.js'

// Ключ значка модели → компонент иконки (модель не знает про React).
const ICONS = {
  document: IconDocument,
  package: IconPackage,
  calculator: IconCalculator,
  'shield-check': IconShieldCheck,
}

// Список разделов: карточка-список ссылок, в строке — значок-плитка, название и чипы-счётчики.
// IconTile вставляется без size: размер слота (2.5rem, на узком 2rem) задаёт сам список.
// status: 'loading' — чипы-заглушки и aria-busy; 'ready' — числа и «— подпись» у упавших; 'error' — чипов нет.
// data-counter на каждом чипе — ключ fetchTenderHubCounters (по нему тесты и снимки читают числа).
export default function TendersSections({ sections, status, counts, failed }) {
  return (
    <LinkList label="Разделы тендеров" busy={status === 'loading'}>
      {sections.map((section) => {
        const Icon = ICONS[section.icon]
        const chips = status === 'error' ? [] : sectionChips(section, counts, failed)
        return (
          <LinkListItem
            key={section.to}
            to={section.to}
            icon={<IconTile tone={section.tone}><Icon /></IconTile>}
            title={section.title}
            meta={chips.length > 0 ? chips.map((chip) => (
              <CountChip
                key={chip.key}
                value={chip.value}
                label={chip.label}
                tone={chip.tone}
                state={chip.state}
                data-counter={chip.key}
              />
            )) : null}
          />
        )
      })}
    </LinkList>
  )
}
