// Карточка-список ссылок: <nav aria-label> → <ul> одной карточкой, внутри — <LinkListItem>.
//
// label     — доступное имя навигации (aria-label);
// busy      — данные строк ещё грузятся (aria-busy="true"); ширина строк от этого не меняется;
// className — дополнительный класс корня.
//
// Корень — контейнер по ширине (container-type: inline-size): строки перестраиваются по ширине самого списка.
export default function LinkList({ label, busy = false, className = '', children }) {
  return (
    <nav className={`sh-link-list ${className}`.trim()} aria-label={label} aria-busy={busy ? 'true' : undefined}>
      <ul className="sh-link-list__items">{children}</ul>
    </nav>
  )
}
