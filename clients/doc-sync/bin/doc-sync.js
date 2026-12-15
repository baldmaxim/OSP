#!/usr/bin/env node
// Точка входа программы выгрузки заявок ДП/ДС. Вся работа — в lib/cli.js (команды, коды выхода). Здесь main()
// вызывается безусловно, поэтому запуск через символьную ссылку, junction или ярлык работает так же, как прямой.
import { main } from '../lib/cli.js'
import { EXIT } from '../lib/runner.js'

main().then((code) => { process.exitCode = code }, (err) => {
  process.stderr.write(`Ошибка: ${err?.message ?? err}\n`)
  process.exitCode = EXIT.ERROR
})
