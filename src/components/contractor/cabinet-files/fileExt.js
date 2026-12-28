// Расширение для метки у имени файла: «xlsx», «pdf»; без расширения — пусто.
export function fileExt(name) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(String(name || ''))
  return m ? m[1].toLowerCase() : ''
}
