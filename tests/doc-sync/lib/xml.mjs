// Крошечный разборщик XML для тестов задачи Планировщика: элементы, атрибуты, текст, пять стандартных сущностей,
// объявление и комментарии. Строгий: незакрытый или неверно вложенный тег — исключение, поэтому тест заодно проверяет,
// что подстановки в шаблон не ломают разметку. Пространство имён не разбирается (имена как в файле).

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decode = (text) => text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (all, name) => {
  if (name[0] === '#') return String.fromCodePoint(name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)))
  return ENTITIES[name]
})

export function parseXml(source) {
  let text = String(source)
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  const declaration = /^<\?xml\s+([^?]*)\?>/.exec(text)
  const root = { name: '#document', attrs: {}, children: [], text: '' }
  const stack = [root]
  let i = declaration ? declaration[0].length : 0
  while (i < text.length) {
    if (text[i] === '<') {
      if (text.startsWith('<!--', i)) {
        const end = text.indexOf('-->', i)
        if (end < 0) throw new Error('XML: не закрыт комментарий')
        i = end + 3
        continue
      }
      const end = text.indexOf('>', i)
      if (end < 0) throw new Error('XML: не закрыт тег')
      const body = text.slice(i + 1, end)
      i = end + 1
      if (body[0] === '/') {
        const name = body.slice(1).trim()
        const open = stack.pop()
        if (!open || open.name !== name) throw new Error(`XML: закрывающий тег </${name}> не парный (${open?.name})`)
        continue
      }
      const selfClosing = body.endsWith('/')
      const match = /^([^\s/]+)([\s\S]*?)\/?$/.exec(body)
      const node = { name: match[1], attrs: {}, children: [], text: '' }
      for (const attr of match[2].matchAll(/([^\s=]+)\s*=\s*"([^"]*)"/g)) node.attrs[attr[1]] = decode(attr[2])
      stack.at(-1).children.push(node)
      if (!selfClosing) stack.push(node)
    } else {
      const end = text.indexOf('<', i)
      const chunk = text.slice(i, end < 0 ? text.length : end)
      stack.at(-1).text += decode(chunk)
      i = end < 0 ? text.length : end
    }
  }
  if (stack.length !== 1) throw new Error(`XML: не закрыт тег <${stack.at(-1).name}>`)
  return { declaration: declaration?.[1] ?? null, root: root.children[0] }
}

// Потомки по пути «A/B/C»; возвращает список узлов.
export function select(node, pathText) {
  let nodes = [node]
  for (const part of pathText.split('/')) nodes = nodes.flatMap((n) => n.children.filter((c) => c.name === part))
  return nodes
}

// Текст единственного узла по пути; нет узла или их несколько — исключение.
export function textAt(node, pathText) {
  const found = select(node, pathText)
  if (found.length !== 1) throw new Error(`XML: по пути ${pathText} найдено узлов: ${found.length}`)
  return found[0].text.trim()
}
