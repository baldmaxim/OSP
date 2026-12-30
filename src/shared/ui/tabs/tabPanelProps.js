// Свойства панели вкладки. id вкладки — `<префикс>-<ключ>-tab`, панели — `<префикс>-<ключ>`.
export default function tabPanelProps(idPrefix, key) {
  const id = `${idPrefix}-${key}`
  return { id, role: 'tabpanel', 'aria-labelledby': `${id}-tab` }
}
